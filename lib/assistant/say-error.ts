// A write that stopped for a reason the person should hear ("Mark this job
// Done on its own page."): lib/assistant/core.ts says this message instead
// of the general "That didn't work". Nothing was saved when it is thrown.
export class SayError extends Error {}
