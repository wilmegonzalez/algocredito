// Marca interna del entrypoint Admin. Una variable de entorno sola nunca exime
// al API público de sus requisitos comerciales de producción.
let administrativeProcess = false;
export function initializeAdministrativeProcess(): void { administrativeProcess = true; }
export function isAdministrativeProcess(): boolean { return administrativeProcess; }
