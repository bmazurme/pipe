// Worker's log flush batches ~1.5s of output at a time; 64 KiB sits comfortably
// above that while keeping each append (which rewrites the whole `logs` column)
// bounded.
export const MAX_LOG_CHUNK_LENGTH = 64 * 1024;
export const MAX_ERROR_MESSAGE_LENGTH = 8 * 1024;

// Total cap on a job's stored `logs`. Every append rewrites the whole TOASTed value, so an
// unbounded log makes write cost grow with the square of its size. Past the cap appends are no-ops.
export const MAX_JOB_LOG_CHARS = 4_000_000;
export const jobLogTruncationMarker = (max: number = MAX_JOB_LOG_CHARS) =>
  `\n[log truncated at ${max} chars — the rest of this run is not stored]\n`;
