// A machine's own name as its agents report it (a board, the cloud VM, a NAS): letters, digits, dot, underscore, dash.
export const HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,98}$/;
