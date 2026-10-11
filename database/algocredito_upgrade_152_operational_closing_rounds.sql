-- H15-02: preserve confirmed operational closing rounds, never recalculate money.
-- One current tenant/date row remains the authority for operational barriers.
-- Immutable round content and subsequent reopen metadata are separate append-only
-- children. Only the existing closing row's transactional trigger writes them.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='operational_day_closures'::regclass
                 AND conname='operational_day_identity_152') THEN
  ALTER TABLE operational_day_closures ADD CONSTRAINT operational_day_identity_152
   UNIQUE (tenant_id,id,operational_date);
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS operational_day_closing_rounds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 closure_id uuid NOT NULL,
 operational_date date NOT NULL,
 round_number integer NOT NULL,
 provenance varchar(20) NOT NULL,
 closed_by uuid NOT NULL,
 closed_at timestamptz NOT NULL,
 closing_notes text,
 summary jsonb NOT NULL,
 CONSTRAINT operational_round_identity_152 UNIQUE(tenant_id,closure_id,round_number),
 CONSTRAINT operational_round_tenant_id_152 UNIQUE(tenant_id,id),
 CONSTRAINT operational_round_closure_152 FOREIGN KEY(tenant_id,closure_id,operational_date)
  REFERENCES operational_day_closures(tenant_id,id,operational_date) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT operational_round_provenance_152 CHECK (
  (provenance='LEGACY' AND round_number=0) OR (provenance='CONFIRMED' AND round_number>0)),
 CONSTRAINT operational_round_summary_152 CHECK(jsonb_typeof(summary)='object')
);
CREATE INDEX IF NOT EXISTS operational_round_history_152
 ON operational_day_closing_rounds(tenant_id,operational_date DESC,round_number DESC);
CREATE TABLE IF NOT EXISTS operational_day_round_reopenings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 round_id uuid NOT NULL,
 reopened_by uuid NOT NULL,
 reopened_at timestamptz NOT NULL,
 reopen_reason text NOT NULL,
 CONSTRAINT operational_round_reopening_152 UNIQUE(tenant_id,round_id),
 CONSTRAINT operational_reopening_round_152 FOREIGN KEY(tenant_id,round_id)
  REFERENCES operational_day_closing_rounds(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT operational_reopening_reason_152 CHECK(length(btrim(reopen_reason))>=10)
);
ALTER TABLE operational_day_closing_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_day_closing_rounds FORCE ROW LEVEL SECURITY;
ALTER TABLE operational_day_round_reopenings ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_day_round_reopenings FORCE ROW LEVEL SECURITY;
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['operational_day_closing_rounds','operational_day_round_reopenings'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=tab AND policyname='tenant_isolation') THEN
   EXECUTE format($policy$CREATE POLICY tenant_isolation ON %I USING (tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid)) WITH CHECK (tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))$policy$,tab);
  END IF;
 END LOOP;
END $$;
-- Preserve only the surviving snapshot, exactly as stored. 0/LEGACY explicitly
-- means the original round number is unknown, not a reconstructed first round.
DO $$ DECLARE tenant uuid; previous text := current_setting('app.tenant_id',true); BEGIN
 FOR tenant IN SELECT id FROM organizations ORDER BY id LOOP
  PERFORM set_config('app.tenant_id',tenant::text,true);
  INSERT INTO operational_day_closing_rounds(tenant_id,closure_id,operational_date,round_number,
    provenance,closed_by,closed_at,closing_notes,summary)
  SELECT c.tenant_id,c.id,c.operational_date,0,'LEGACY',c.closed_by,c.closed_at,c.closing_notes,c.summary
   FROM operational_day_closures c WHERE c.tenant_id=tenant
    AND NOT EXISTS(SELECT 1 FROM operational_day_closing_rounds r WHERE r.tenant_id=c.tenant_id AND r.closure_id=c.id);
  INSERT INTO operational_day_round_reopenings(tenant_id,round_id,reopened_by,reopened_at,reopen_reason)
  SELECT c.tenant_id,r.id,c.reopened_by,c.reopened_at,c.reopen_reason
   FROM operational_day_closures c JOIN operational_day_closing_rounds r
     ON r.tenant_id=c.tenant_id AND r.closure_id=c.id AND r.provenance='LEGACY'
   WHERE c.tenant_id=tenant AND c.status='REOPENED'
  ON CONFLICT(tenant_id,round_id) DO NOTHING;
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
END $$;
CREATE OR REPLACE FUNCTION operational_round_immutable_152() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 RAISE EXCEPTION 'Confirmed operational closing evidence cannot be modified or deleted' USING ERRCODE='23514';
END $$;
CREATE OR REPLACE FUNCTION operational_round_capture_152() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE latest operational_day_closing_rounds%ROWTYPE;
BEGIN
 IF NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id',true),'')::uuid THEN
  RAISE EXCEPTION 'Operational closing history requires its tenant context' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' THEN
  IF (NEW.tenant_id,NEW.id,NEW.operational_date) IS DISTINCT FROM (OLD.tenant_id,OLD.id,OLD.operational_date) THEN
   RAISE EXCEPTION 'Operational closing identity cannot be changed' USING ERRCODE='23514';
  END IF;
  IF OLD.status='CLOSED' AND NEW.status='REOPENED' THEN
   IF (NEW.summary,NEW.closed_by,NEW.closed_at,NEW.closing_notes) IS DISTINCT FROM (OLD.summary,OLD.closed_by,OLD.closed_at,OLD.closing_notes) THEN
    RAISE EXCEPTION 'Reopening cannot modify the confirmed snapshot' USING ERRCODE='23514';
   END IF;
   SELECT * INTO STRICT latest FROM operational_day_closing_rounds
    WHERE tenant_id=NEW.tenant_id AND closure_id=NEW.id ORDER BY round_number DESC LIMIT 1;
   INSERT INTO operational_day_round_reopenings(tenant_id,round_id,reopened_by,reopened_at,reopen_reason)
    VALUES(NEW.tenant_id,latest.id,NEW.reopened_by,NEW.reopened_at,NEW.reopen_reason);
   RETURN NULL;
  ELSIF NOT (OLD.status='REOPENED' AND NEW.status='CLOSED') THEN
   IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'A confirmed round requires an explicit reopen and reclose' USING ERRCODE='23514';
   END IF;
   RETURN NULL;
  END IF;
 END IF;
 IF NEW.status<>'CLOSED' THEN
  RAISE EXCEPTION 'A new closing must be confirmed before creating history' USING ERRCODE='23514';
 END IF;
 INSERT INTO operational_day_closing_rounds(tenant_id,closure_id,operational_date,round_number,
   provenance,closed_by,closed_at,closing_notes,summary)
 SELECT NEW.tenant_id,NEW.id,NEW.operational_date,coalesce(max(round_number),0)+1,
   'CONFIRMED',NEW.closed_by,NEW.closed_at,NEW.closing_notes,NEW.summary
 FROM operational_day_closing_rounds WHERE tenant_id=NEW.tenant_id AND closure_id=NEW.id;
 RETURN NULL;
END $$;
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['operational_day_closing_rounds','operational_day_round_reopenings'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass(tab) AND tgname='operational_round_immutable_152') THEN
   EXECUTE format('CREATE TRIGGER operational_round_immutable_152 BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION operational_round_immutable_152()',tab);
   EXECUTE format('CREATE TRIGGER operational_round_no_truncate_152 BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION operational_round_immutable_152()',tab);
  END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='operational_day_closures'::regclass AND tgname='operational_round_capture_152') THEN
  CREATE TRIGGER operational_round_capture_152 AFTER INSERT OR UPDATE ON operational_day_closures
   FOR EACH ROW EXECUTE FUNCTION operational_round_capture_152();
 END IF;
END $$;
REVOKE ALL ON FUNCTION operational_round_capture_152() FROM PUBLIC;
REVOKE ALL ON FUNCTION operational_round_immutable_152() FROM PUBLIC;
REVOKE ALL ON TABLE operational_day_closing_rounds,operational_day_round_reopenings FROM PUBLIC;
COMMENT ON TABLE operational_day_closing_rounds IS 'H15-02 immutable evidence from the existing tenant/date closure; LEGACY/0 preserves only the last surviving pre-upgrade snapshot with unknown historical ordinal.';
INSERT INTO schema_migrations(version,name) VALUES(152,'operational_closing_rounds') ON CONFLICT(version) DO NOTHING;
COMMIT;
