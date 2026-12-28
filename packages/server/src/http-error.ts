export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}
