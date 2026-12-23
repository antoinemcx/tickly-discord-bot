import { OAuthError } from "./OAuthError";

/** Thrown when Todoist rejects the user's access token with HTTP 401. */
export class UnauthorizedError extends OAuthError {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}
