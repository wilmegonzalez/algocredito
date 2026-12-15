import { selfReviewBlocked } from './self-review';

describe('selfReviewBlocked', () => {
  it('bloquea la revisión propia de quien no es propietario', () => {
    expect(selfReviewBlocked('u1', { isTenantOwner: false, userId: 'u1' })).toBeTrue();
  });

  it('deja revisar a otra persona', () => {
    expect(selfReviewBlocked('u1', { isTenantOwner: false, userId: 'u2' })).toBeFalse();
  });

  it('mantiene la excepción del propietario', () => {
    expect(selfReviewBlocked('u1', { isTenantOwner: true, userId: 'u1' })).toBeFalse();
  });

  it('sin datos del creador no inventa un bloqueo', () => {
    expect(selfReviewBlocked(undefined, { isTenantOwner: false, userId: 'u1' })).toBeFalse();
  });
});
