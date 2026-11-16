/** Server-selected mode; absent supports the previous account DTO during upgrades. */
export function accountNewActivityAllowed(account:{licenseMode?:string}|null|undefined):boolean {
  return account?.licenseMode === undefined || account.licenseMode === 'FULL';
}
export function accountExitAllowed(account:{licenseMode?:string}|null|undefined):boolean {
  return account?.licenseMode !== 'READ_ONLY';
}
