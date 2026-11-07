import { DpopService } from './dpop.service';

describe('DpopService', () => {
  let service: DpopService;

  beforeEach(async () => {
    service = new DpopService();
    await service.removeKey();
  });

  afterEach(async () => {
    await service.removeKey();
  });

  it('creates a non-exportable P-256 private key and persists the CryptoKey in IndexedDB', async () => {
    const created = await service.rotateKey();
    expect(created.privateKey.extractable).toBeFalse();
    expect(created.privateKey.algorithm.name).toBe('ECDSA');
    expect((created.privateKey.algorithm as EcKeyAlgorithm).namedCurve).toBe('P-256');
    expect(created.publicJwk.d).toBeUndefined();
    expect(created.publicJwk.key_ops).toBeUndefined();
    expect(created.publicJwk.ext).toBeUndefined();

    await expectAsync(
      crypto.subtle.exportKey('jwk', created.privateKey)
    ).toBeRejected();

    const reloadedService = new DpopService();
    const reloaded = await reloadedService.currentKey();
    expect(reloaded?.publicJwk.x).toBe(created.publicJwk.x);
    expect(reloaded?.privateKey.type).toBe('private');
  });

  it('cannot create a proof after browser key storage is erased', async () => {
    await service.rotateKey();
    await service.removeKey();
    await expectAsync(service.createProof({
      method: 'GET',
      url: '/api/clients',
      accessToken: 'copied-token'
    })).toBeRejectedWithError('DPOP_PRIVATE_KEY_MISSING');
  });

  it('una respuesta tardía de otra pestaña no resucita la clave ya borrada al cerrar sesión', async () => {
    const otherTab = new DpopService();
    await service.rotateKey();
    await otherTab.currentKey();
    await service.removeKey();
    await otherTab.setNonce('late-nonce');
    expect(await new DpopService().currentKey()).toBeNull();
  });

  it('una respuesta tardía de otra pestaña no sustituye la clave de un acceso posterior', async () => {
    const otherTab = new DpopService();
    await service.rotateKey();
    await otherTab.currentKey();
    const newer = await service.rotateKey();
    await otherTab.setNonce('late-nonce');
    const stored = await new DpopService().currentKey();
    expect(stored?.publicJwk.x).toBe(newer.publicJwk.x);
    expect(stored?.nonce).toBeUndefined();
  });

  it('dos escrituras seguidas conservan la última y quedan guardadas al resolverse', async () => {
    await service.rotateKey();
    void service.setNonce('first-nonce');
    await service.setNonce('second-nonce');
    expect((await new DpopService().currentKey())?.nonce).toBe('second-nonce');
  });

  it('reloadKey lee el nonce que otra pestaña acaba de guardar', async () => {
    const otherTab = new DpopService();
    await service.rotateKey();
    await otherTab.currentKey();
    await service.setNonce('rotated-by-other-tab');
    expect((await otherTab.reloadKey())?.nonce).toBe('rotated-by-other-tab');
  });
});
