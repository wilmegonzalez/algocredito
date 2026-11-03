  // Diagnostic extension only. Canonical fixture helpers above are copied verbatim
  // at runtime; financial services, SQL, constraints and existing tests stay intact.
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const { repository } = await import('../src/core/database/repository.js');
  const alerts = await import('../src/modules/accounts/account-autodebit-alerts.service.js');
  const scope = new AsyncLocalStorage<string>();
  const evidence: any[] = [];
  const errors: any[] = [];
  const saved = repository.withTenant;
  const original = saved.bind(repository);
  let hook: (tag: string, text: string, client: any, result: any) => Promise<void> = async () => {};
  let afterCommit: (tag: string, touched: boolean) => void = () => {};
  repository.withTenant = ((tenant: string, work: any, options: any) => {
    const tag = scope.getStore() ?? '';
    let touched = false;
    return original(tenant, async client => {
      if (tag === 'deadlock-worker') await client.query("SET LOCAL deadlock_timeout = '50ms'");
      if (tag === 'deadlock-scanner') await client.query("SET LOCAL deadlock_timeout = '4s'");
      const proxy = new Proxy(Object.create(client), { get(target, key) {
        if (key === 'query') return async (...args: any[]) => {
          const text = typeof args[0] === 'string' ? args[0] : args[0]?.text ?? '';
          try {
            const result = await (client.query as any)(...args);
            if (text === 'SET CONSTRAINTS ALL IMMEDIATE') touched = true;
            await hook(tag, text, client, result);
            return result;
          } catch (error: any) {
            errors.push({ tag, pid: (client as any).processID, code: error.code ?? null,
              statement: text.replace(/\s+/g, ' ').slice(0, 160) });
            throw error;
          }
        };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(client) : value;
      } });
      return work(proxy);
    }, options).then(result => { afterCommit(tag, touched); return result; });
  }) as typeof repository.withTenant;
  t.after(() => { repository.withTenant = saved; });
  const admin = new pg.Client({ connectionString: process.env.INVESTIGATION_ADMIN_URL });
  await admin.connect();
  t.after(() => admin.end());
  const waitFor = async (predicate: () => Promise<boolean>, label: string) => {
    const until = Date.now() + 12_000;
    while (!await predicate()) {
      assert.ok(Date.now() < until, label);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  };
  async function setup(label: string) {
    const w = await world(label);
    const c = await customer(w.f), account = await activeAccount(w, c), credit = await loan(w, c);
    await fund(w, account, '20000.00');
    const mandate = await activeMandate(w, credit.id, account.id);
    await run(w, new Date(Date.now() - 6 * 3600_000));
    const [execution] = await executions(w, mandate.id);
    assert.equal(execution.status, 'SCHEDULED');
    return { w, account, credit, mandate, execution, before: await counts(w) };
  }
  type Case = Awaited<ReturnType<typeof setup>>;
  async function unchanged(c: Case) {
    assert.deepEqual(await counts(c.w), c.before, 'no partial economic records');
    assert.equal((await balance(c.w, c.account.id)).ledgerBalance, '20000.00');
    const rows = await executions(c.w, c.mandate.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'SCHEDULED');
    assert.equal(rows[0].attempts, 0);
    assert.deepEqual(await attempts(c.w, rows[0].id), []);
    assert.equal(rows[0].payment_id, null);
    assert.equal(rows[0].receipt_number, null);
    await reconcile(c.w);
    evidence.push({ case: 'rolled-back', tenant: c.w.f.tenantId, execution: rows[0],
      counts: await counts(c.w), balance: '20000.00', attempts: [] });
  }
  async function recovered(c: Case, asOf = new Date(), expectedAttempts = 1) {
    const settled = await Promise.allSettled([run(c.w, asOf), run(c.w, asOf), run(c.w, asOf)]);
    assert.equal(settled.filter(r => r.status === 'rejected').length, 0);
    await run(c.w); await run(c.w, minutesLater(30));
    const rows = await executions(c.w, c.mandate.id);
    assert.equal(rows.length, 1, 'no duplicate obligation');
    const done = rows[0];
    assert.equal(done.status, 'SUCCEEDED');
    assert.equal(done.due, c.w.day, 'planned period was recovered');
    assert.equal(done.attempts, expectedAttempts);
    assert.equal((await attempts(c.w, done.id)).length, expectedAttempts);
    assert.equal((await balance(c.w, c.account.id)).ledgerBalance,
      (20000 - Number(c.credit.firstInstallment)).toFixed(2));
    const check = (await sql(c.w.f, `SELECT count(*)::int AS n,
      bool_and(lp.payment_id=x.payment_id AND lp.receipt_number=x.receipt_number
        AND lp.voucher_number=x.voucher_number AND lp.amount=x.amount AND lp.status='EXECUTED'
        AND p.receipt_number=x.receipt_number) AS coherent
      FROM customer_account_autodebit_executions x
      JOIN customer_account_loan_payments lp ON lp.tenant_id=x.tenant_id AND lp.execution_id=x.id
      JOIN payments p ON p.tenant_id=x.tenant_id AND p.id=x.payment_id
      WHERE x.tenant_id=$1 AND x.id=$2`, [c.w.f.tenantId, done.id])).rows[0];
    assert.equal(check.n, 1); assert.equal(check.coherent, true);
    const receipt = (await sql(c.w.f, 'SELECT snapshot FROM payment_receipts WHERE tenant_id=$1 AND payment_id=$2',
      [c.w.f.tenantId, done.payment_id])).rows;
    assert.equal(receipt.length, 1);
    assert.equal(receipt[0].snapshot.accountDebit.voucherNumber, done.voucher_number);
    assert.equal(receipt[0].snapshot.accountDebit.mandateReference, c.mandate.consentReference);
    const voucher = await call(c.w.f, () => loanPayments.loanPaymentVoucher(req(c.w.f, c.w.f.ownerId, {},
      { loanPaymentId: done.loan_payment_id }))) as any;
    assert.equal(voucher.snapshot.origin, 'AUTO_DEBIT');
    assert.equal(voucher.snapshot.mandate.reference, c.mandate.consentReference);
    assert.equal(voucher.snapshot.authorization.method, 'STANDING_MANDATE');
    assert.equal((await sql(c.w.f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1
      AND action='ACCOUNT_AUTODEBIT_EXECUTED' AND metadata->>'executionId'=$2`,
    [c.w.f.tenantId, done.id])).rows[0].n, 1, 'one durable execution audit');
    assert.equal((await sql(c.w.f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1
      AND action='ACCOUNT_AUTODEBIT_ATTEMPT_FAILED' AND metadata->>'executionId'=$2`,
    [c.w.f.tenantId, done.id])).rows[0].n, expectedAttempts - 1, 'durable failed-attempt audit');
    const after = await counts(c.w);
    assert.equal(after.payments - c.before.payments, 1);
    assert.equal(after.automatic - c.before.automatic, 1);
    assert.equal(after.vouchers - c.before.vouchers, 1);
    assert.equal(after.movements - c.before.movements, 1);
    assert.equal(after.events - c.before.events, 1);
    assert.equal(after.cash, c.before.cash, 'no cash movement for account-funded payment');
    await reconcile(c.w);
    evidence.push({ case: c.w.f.tenantId, execution: done, counts: after, coherent: check.coherent });
  }
  await t.test('55P03 records one retry, no25P02, cooldown and one recovered debit', async () => {
    const c = await setup('lock-timeout');
    const blocker = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query("SELECT set_config('app.tenant_id',$1,true)", [c.w.f.tenantId]);
    await blocker.query('SELECT id FROM loans WHERE id=$1 FOR UPDATE', [c.credit.id]);
    const start = errors.length;
    try {
      const result = await Promise.allSettled([0, 1, 2].map(n => scope.run(`timeout-${n}`, () => run(c.w))));
      assert.ok(result.every(r => r.status === 'fulfilled'));
      const failure = errors.slice(start).find(e => e.code === '55P03' && /FROM loans/.test(e.statement));
      assert.ok(failure);
      assert.ok(!errors.slice(start).some(e => e.code === '25P02'));
      const [pending] = await executions(c.w, c.mandate.id);
      assert.equal(pending.status, 'RETRY_PENDING'); assert.equal(pending.attempts, 1);
      assert.equal(pending.last_outcome, 'TECHNICAL_ERROR');
      await run(c.w);
      assert.equal((await executions(c.w,c.mandate.id))[0].attempts,1,'cooldown prevents early retry');
      assert.equal((await attempts(c.w, pending.id))[0].outcome, 'TECHNICAL_ERROR');
      assert.deepEqual(await counts(c.w), c.before);
      assert.equal((await balance(c.w, c.account.id)).ledgerBalance, '20000.00');
      // The same physical pool connection must be usable after the outer rollback.
      const leases: any[] = [];
      try {
        for (let n = 0; n < pool.totalCount; n++) leases.push(await pool.connect());
        const reused = leases.find(client => client.processID === failure.pid);
        assert.ok(reused, 'failed backend returned safely to pool');
        assert.equal((await reused.query('SELECT 1 AS ok')).rows[0].ok, 1);
        evidence.push({ case: 'pool-reuse-after-rollback', pid: failure.pid, ok: true });
      } finally { for (const client of leases) client.release(); }
    } finally { await blocker.query('ROLLBACK'); await blocker.end(); }
    // Already planned obligations must remain claimable beyond the planning
    // catch-up horizon (3 days); financial date/calculations still use real now.
    await recovered(c, new Date(Date.now() + 4 * 24 * 3600_000), 2);
  });
  await t.test('three real scanners skip worker claims without FK lock inversion', async () => {
    const c = await setup('scanner-deadlock');
    const claimed = deferred(), release = deferred();
    let workerPid = 0, scannerPid = 0, stopped = false;
    const start = errors.length;
    hook = async (tag, text, client, result) => {
      if (tag === 'deadlock-worker' && /FROM customer_account_autodebit_executions/.test(text)
        && /FOR UPDATE SKIP LOCKED/.test(text) && result.rows.length && !stopped) {
        stopped = true; workerPid = client.processID; claimed.resolve(); await release.promise;
      }
      if (tag === 'deadlock-scanner') scannerPid = client.processID;
    };
    const worker = scope.run('deadlock-worker', () => run(c.w)).then(value => ({ value }), error => ({ error }));
    let scanner: Promise<any> | undefined;
    try {
      await waitFor(async () => stopped, 'worker must claim execution');
      scanner = scope.run('deadlock-scanner', async () => {
        const scans = await Promise.all([0,1,2].map(() => alerts.runAutoDebitAlertScan(c.w.f.tenantId)));
        assert.ok(scans.every(scan => scan !== null));
        return { raised: scans.reduce((sum, scan) => sum + scan!.raised, 0) };
      })
        .then(value => ({ value }), error => ({ error }));
      const sr = await scanner;
      assert.equal(sr.value.raised, 0, 'busy execution is skipped without FK locks');
      release.resolve();
      const wr = await worker;
      assert.ok(!(wr as any).error);
      assert.ok(!errors.slice(start).some(e => ['40P01','25P02','55P03'].includes(e.code)));
    } finally { release.resolve(); await Promise.allSettled([worker, ...(scanner ? [scanner] : [])]); hook = async () => {}; }
    await recovered(c);
  });
  await t.test('three SQL timeouts exhaust configured maximum, never debit or bypass cooldown', async () => {
    const c=await setup('bounded-sql-retries');
    const blocker=new pg.Client({connectionString:process.env.DATABASE_URL});
    await blocker.connect(); await blocker.query('BEGIN');
    await blocker.query("SELECT set_config('app.tenant_id',$1,true)",[c.w.f.tenantId]);
    await blocker.query('SELECT id FROM loans WHERE id=$1 FOR UPDATE',[c.credit.id]);
    try {
      for(let n=1;n<=3;n++) {
        await run(c.w,minutesLater((n-1)*16));
        const [x]=await executions(c.w,c.mandate.id);
        assert.equal(x.attempts,n); assert.equal(x.last_outcome,'TECHNICAL_ERROR');
        assert.equal(x.status,n===3?'FAILED':'RETRY_PENDING');
      }
    } finally {await blocker.query('ROLLBACK'); await blocker.end();}
    await run(c.w,minutesLater(49));
    const [x]=await executions(c.w,c.mandate.id);
    assert.equal(x.status,'FAILED'); assert.equal(x.attempts,3);
    assert.equal((await attempts(c.w,x.id)).length,3);
    assert.deepEqual(await counts(c.w),c.before);
    assert.equal((await balance(c.w,c.account.id)).ledgerBalance,'20000.00');
    await reconcile(c.w);
  });
  await t.test('external real deadlock40P01 records bounded retry without25P02', async () => {
    const c = await setup('external-deadlock');
    const blocker = new pg.Client({connectionString: process.env.DATABASE_URL});
    await blocker.connect(); await blocker.query('BEGIN');
    await blocker.query("SET LOCAL deadlock_timeout='4s'");
    await blocker.query("SELECT set_config('app.tenant_id',$1,true)",[c.w.f.tenantId]);
    await blocker.query('SELECT id FROM loans WHERE id=$1 FOR UPDATE',[c.credit.id]);
    let pid=0;
    hook=async(tag,text,client,result)=>{
      if(tag==='deadlock-worker' && /FOR UPDATE SKIP LOCKED/.test(text) && result.rows.length) pid=client.processID;
    };
    const start=errors.length;
    const worker=scope.run('deadlock-worker',()=>run(c.w));
    try {
      await waitFor(async()=>Boolean(pid) && (await admin.query('SELECT pg_blocking_pids($1) AS b',[pid])).rows[0].b.length>0,
        'worker waits for blocked loan');
      await blocker.query('SELECT id FROM customer_account_autodebit_executions WHERE id=$1 FOR UPDATE',[c.execution.id]);
      await worker;
      assert.ok(errors.slice(start).some(e=>e.code==='40P01'));
      assert.ok(!errors.slice(start).some(e=>e.code==='25P02'));
      const [pending]=await executions(c.w,c.mandate.id);
      assert.equal(pending.status,'RETRY_PENDING'); assert.equal(pending.attempts,1);
      assert.equal(pending.last_outcome,'TECHNICAL_ERROR');
      assert.deepEqual(await counts(c.w),c.before);
    } finally {await blocker.query('ROLLBACK'); await blocker.end(); await Promise.allSettled([worker]); hook=async()=>{};}
    await recovered(c, minutesLater(16), 2);
  });
  await t.test('terminate backend after economic writes but before COMMIT; restart recovers once', async () => {
    const c = await setup('precommit-crash');
    let killed = false;
    hook = async (tag, text, client) => {
      if (tag === 'kill-worker' && text === 'SET CONSTRAINTS ALL IMMEDIATE' && !killed) {
        killed = true;
        // Assert monetary writes remain invisible to another connection.
        assert.deepEqual(await counts(c.w), c.before);
        await admin.query('SELECT pg_terminate_backend($1)', [client.processID]);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    };
    try {
      const [result] = await Promise.allSettled([scope.run('kill-worker', () => run(c.w))]);
      assert.equal(killed, true); assert.equal(result.status, 'rejected');
    } finally { hook = async () => {}; }
    await unchanged(c);
    await recovered(c);
  });
  await t.test('lost application acknowledgement AFTER real COMMIT; restart never repeats debit', async () => {
    const c = await setup('postcommit-ack-loss');
    let lost = false;
    afterCommit = (tag, touched) => {
      if (tag === 'lose-ack' && touched && !lost) { lost = true; throw Error('DIAGNOSTIC_ACK_LOST_AFTER_COMMIT'); }
    };
    try { await assert.rejects(scope.run('lose-ack', () => run(c.w)), /DIAGNOSTIC_ACK_LOST_AFTER_COMMIT/); }
    finally { afterCommit = () => {}; }
    assert.equal(lost, true);
    assert.equal((await executions(c.w, c.mandate.id))[0].status, 'SUCCEEDED');
    await recovered(c);
  });

  // Real independent Node processes: killing the worker closes its PostgreSQL
  // connection. No network acknowledgement or financial result is fabricated.
  const { spawn } = await import('node:child_process');
  const childProgram = `
    process.env.DEV_SUBSCRIPTION_SIMULATOR = 'true';
    const {pool,withTenant} = await import('./src/core/database/database.js');
    const {repository} = await import('./src/core/database/repository.js');
    const {selectSimulation} = await import('./src/modules/subscriptions/dev-subscription.service.js');
    const {runAutoDebits} = await import('./src/modules/accounts/account-autodebit-runner.service.js');
    const tenant = process.env.DIAGNOSTIC_TENANT;
    await withTenant(tenant,c=>selectSimulation(c,tenant,{plan:'ESSENTIAL',cycle:'MONTHLY',status:'ACTIVE',
      usage:{users:0,clients:0,loans:0,branches:0,loanProducts:0}}));
    const original = repository.withTenant.bind(repository);
    const pause = async (stage,pid) => {
      process.send({stage,pid}); await new Promise(()=>{});
    };
    repository.withTenant = (tenant,work,options) => {
      let touched=false, pid=0;
      return original(tenant,async client=>{
        pid=client.processID;
        const proxy = new Proxy(Object.create(client),{get(target,key){
          if(key==='query') return async (...args)=>{
            const result=await client.query(...args);
            if(args[0]==='SET CONSTRAINTS ALL IMMEDIATE') {
              touched=true;
              if(process.env.DIAGNOSTIC_STOP==='before-commit') await pause('before-commit',pid);
            }
            return result;
          };
          const value=Reflect.get(target,key);
          return typeof value==='function'?value.bind(client):value;
        }});
        return work(proxy);
      },options).then(async result=>{
        if(touched && process.env.DIAGNOSTIC_STOP==='after-commit') await pause('after-commit',pid);
        return result;
      });
    };
    try {
      const summary=await runAutoDebits({tenantId:tenant}); process.send({stage:'done',summary});
    } catch(error) {
      process.send({stage:'error',code:error.code??null,message:error.message}); process.exitCode=1;
    } finally {await pool.end(); process.disconnect();}
  `;
  const children = new Set<any>();
  t.after(() => { for (const child of children) child.kill('SIGKILL'); });
  function startProcess(c: Case, stop = '') {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram], {
      cwd: process.cwd(), env: { ...process.env, DIAGNOSTIC_TENANT: c.w.f.tenantId, DIAGNOSTIC_STOP: stop },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    children.add(child);
    let output = '';
    child.stdout?.on('data', data => { output = (output + data).slice(-2500); });
    child.stderr?.on('data', data => { output = (output + data).slice(-2500); });
    const message = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('Child worker timeout: ' + output)); }, 15000);
      child.once('message', value => { clearTimeout(timer); resolve(value); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(Error('Child exited before checkpoint: ' + output)); });
    });
    const exited = new Promise<any>(resolve => child.once('exit', (code, signal) => {
      children.delete(child); resolve({ code, signal });
    }));
    return { child, message, exited };
  }
  for (const stop of ['before-commit', 'after-commit']) {
    await t.test(`real SIGKILL ${stop}; three independent restarted worker processes`, async () => {
      const c = await setup('process-' + stop);
      const first = startProcess(c, stop);
      const checkpoint = await first.message;
      assert.equal(checkpoint.stage, stop);
      first.child.kill('SIGKILL');
      assert.equal((await first.exited).signal, 'SIGKILL');
      await waitFor(async () => !(await admin.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1',
        [checkpoint.pid])).rowCount, 'killed process database connection must disappear');
      if (stop === 'before-commit') await unchanged(c);
      else assert.equal((await executions(c.w, c.mandate.id))[0].status, 'SUCCEEDED');
      const restarted = [startProcess(c), startProcess(c), startProcess(c)];
      const results = await Promise.all(restarted.map(async worker => ({
        result: await worker.message, exit: await worker.exited
      })));
      assert.ok(results.some(r => r.result.stage === 'done' && r.exit.code === 0));
      evidence.push({ case: 'real-process-restart', stop, checkpoint, results });
      await recovered(c);
    });
  }
  console.log('INVESTIGATION_EVIDENCE ' + JSON.stringify({ errors, evidence }));
});
