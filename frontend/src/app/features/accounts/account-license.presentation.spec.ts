import {accountExitAllowed,accountNewActivityAllowed} from './account-license.presentation';
describe('account license presentation',()=>{
 it('full license offers new activity and exit',()=>{expect(accountNewActivityAllowed({licenseMode:'FULL'})).toBeTrue();expect(accountExitAllowed({licenseMode:'FULL'})).toBeTrue();});
 it('exit mode preserves returns without exposing new operations',()=>{expect(accountNewActivityAllowed({licenseMode:'EXIT'})).toBeFalse();expect(accountExitAllowed({licenseMode:'EXIT'})).toBeTrue();});
 it('unknown authority is read-only',()=>{expect(accountNewActivityAllowed({licenseMode:'READ_ONLY'})).toBeFalse();expect(accountExitAllowed({licenseMode:'READ_ONLY'})).toBeFalse();});
});
