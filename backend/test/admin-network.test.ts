import assert from 'node:assert/strict';
import test from 'node:test';
import { addressAllowed, clientAddress, parseCidr, parseCidrList } from '../src/admin/network.js';
import { loadAdminConfig } from '../src/admin/config.js';
import { ADMIN_ROLES, PERMISSIONS, REQUEST_POLICY, hasPermission, permissionsFor } from '../src/admin/rbac.js';

/** AlgoCrédito Admin: red permitida, configuración y roles sin base de datos. */
test('CIDR: IPv4/IPv6, rechazo de inválidos y denegación por defecto', () => {
  const list = parseCidrList('10.32.200.0/24, fd00:ac::/64 192.168.10.7/32');
  assert.equal(list.length, 3);
  assert.equal(addressAllowed('10.32.200.1', list), true);
  assert.equal(addressAllowed('10.32.200.255', list), true);
  assert.equal(addressAllowed('10.32.201.1', list), false);
  assert.equal(addressAllowed('::ffff:10.32.200.9', list), true, 'IPv4 mapeada se compara como IPv4');
  assert.equal(addressAllowed('fd00:ac::1', list), true);
  assert.equal(addressAllowed('fd00:ac:0:1::1', list), false);
  assert.equal(addressAllowed('192.168.10.7', list), true);
  assert.equal(addressAllowed('192.168.10.8', list), false);
  assert.equal(addressAllowed('', list), false);
  assert.equal(addressAllowed('no-es-ip', list), false);
  assert.equal(addressAllowed('10.32.200.1', []), false, 'lista vacía: nada permitido');
  for (const invalid of ['10.32.200.1/24', '10.32.200.0/33', '10.32.200.0', 'host.example/24', '300.1.1.0/24', '::ffff:10.0.0.0/104',
    'fd00::/129', '10.32.200.0/024', '']) {
    assert.throws(() => parseCidrList(invalid), /ADMIN_ALLOWED_CIDRS/, invalid);
  }
  assert.throws(() => parseCidrList('10.32.200.0/24,bad'), /ADMIN_ALLOWED_CIDRS/, 'una entrada inválida invalida la lista');
  assert.throws(() => parseCidrList('0.0.0.0/0'), /universal/);
  assert.equal(parseCidrList('0.0.0.0/0', { allowAnyNetwork: true }).length, 1);
  assert.equal(parseCidrList('10.32.200.0/24,10.32.200.0/24').length, 1, 'duplicados');
  assert.equal(parseCidr('::1/128').family, 6);
  // Agregar, eliminar y sustituir equivalen a reinterpretar la lista completa.
  const replaced = parseCidrList('10.40.0.0/16');
  assert.equal(addressAllowed('10.32.200.1', replaced), false);
  assert.equal(addressAllowed('10.40.3.4', replaced), true);
});

test('dirección del cliente: X-Forwarded-For nunca; X-Real-IP solo desde el proxy local configurado', () => {
  assert.equal(clientAddress('10.32.200.4', '1.2.3.4', null), '10.32.200.4');
  assert.equal(clientAddress('127.0.0.1', '10.32.200.4', null), '127.0.0.1');
  assert.equal(clientAddress('127.0.0.1', '10.32.200.4', '127.0.0.1'), '10.32.200.4');
  assert.equal(clientAddress('::ffff:127.0.0.1', '10.32.200.4', '127.0.0.1'), '10.32.200.4');
  assert.equal(clientAddress('10.0.0.9', '10.32.200.4', '127.0.0.1'), '10.0.0.9', 'otro par no puede declarar su IP');
  assert.equal(clientAddress('127.0.0.1', 'basura', '127.0.0.1'), null, 'cabecera inválida: sin dirección');
});

test('configuración del panel: loopback obligatorio y despliegue privado sin valores abiertos', () => {
  const key = Buffer.alloc(32, 7).toString('base64url');
  const local = loadAdminConfig({ NODE_ENV: 'development', ADMIN_MFA_ENCRYPTION_KEY: key });
  assert.deepEqual(local.allowedCidrs.map((cidr) => cidr.text), ['127.0.0.1/32', '::1/128']);
  assert.equal(local.cookieName, 'acadm_session');
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_BIND_HOST: '0.0.0.0' }), /loopback/);
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_BIND_HOST: '10.32.200.1' }), /loopback/);
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_DEPLOYMENT_MODE: 'private' }), /ADMIN_ALLOWED_CIDRS es obligatorio/);
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_DEPLOYMENT_MODE: 'private', ADMIN_ALLOWED_CIDRS: '10.32.200.0/24' }), /HTTPS/);
  const privateConfig = loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_DEPLOYMENT_MODE: 'private', ADMIN_ALLOWED_CIDRS: '10.32.200.0/24',
    ADMIN_PUBLIC_ORIGIN: 'https://admin.algocredito.internal', ADMIN_TRUSTED_PROXY: '127.0.0.1' });
  assert.equal(privateConfig.cookieName, '__Host-acadm_session');
  assert.equal(privateConfig.cookieSecure, true);
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_DEPLOYMENT_MODE: 'private', ADMIN_ALLOWED_CIDRS: '10.32.200.0/24',
    ADMIN_PUBLIC_ORIGIN: 'https://admin.algocredito.internal', ADMIN_COOKIE_SECURE: 'false' }), /COOKIE_SECURE/);
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: key, ADMIN_TRUSTED_PROXY: '10.0.0.1' }), /loopback/);
  assert.throws(() => loadAdminConfig({ NODE_ENV: 'production', ADMIN_PUBLIC_ORIGIN: 'https://admin.algocredito.internal' }), /ADMIN_MFA_ENCRYPTION_KEY/);
  assert.throws(() => loadAdminConfig({ NODE_ENV: 'production', ADMIN_MFA_ENCRYPTION_KEY: key }), /HTTPS/);
  assert.throws(() => loadAdminConfig({ ADMIN_MFA_ENCRYPTION_KEY: 'corta' }), /32 bytes/);
});

test('roles: sin permisos financieros y segregación declarada por tipo de solicitud', () => {
  const all = Object.keys(PERMISSIONS);
  for (const permission of all) assert.doesNotMatch(permission, /loan|payment|cash|ledger|journal|balance|account\./i);
  assert.deepEqual(permissionsFor(['AUDITOR']).filter((permission) => !permission.endsWith('.view')), [], 'el auditor solo consulta');
  assert.equal(hasPermission(['SUPPORT_OPERATOR'], 'users.sessions.revoke'), false);
  assert.equal(hasPermission(['SUPERADMIN'], 'security.admins.manage'), true);
  assert.equal(hasPermission([], 'dashboard.view'), false, 'sin rol, nada');
  for (const [type, policy] of Object.entries(REQUEST_POLICY)) {
    assert.ok(policy.approve.length > 0 && policy.execute.length > 0, type);
    for (const role of [...policy.request, ...policy.approve, ...policy.execute]) assert.ok(ADMIN_ROLES.includes(role), `${type}:${role}`);
  }
  assert.equal(REQUEST_POLICY.USER_MFA_RESET.approve.includes('SUPPORT_OPERATOR'), false, 'soporte no aprueba resets de MFA');
});
