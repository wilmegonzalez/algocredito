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
});
