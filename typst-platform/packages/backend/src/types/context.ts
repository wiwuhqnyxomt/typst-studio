import type { User, Session } from '@typst/shared';

export interface AppEnv {
  Bindings: {
    /** Where the request came from, as the server saw it; null when it does not say (server.ts). */
    ip: string | null;
  };
  Variables: {
    /** Resolved once a request: who is signed in, by what. `auth` holds the whole answer. */
    auth?: {
      user: User | null;
      session: Session | null;
      token: string | null;
      isBearer: boolean;
    };
    user?: User;
    session?: Session;
    userId?: string;
  };
}
