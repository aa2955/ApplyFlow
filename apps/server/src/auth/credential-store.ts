import { AsyncEntry } from "@napi-rs/keyring";

export interface CredentialStore {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  delete(): Promise<boolean>;
}

export class SystemCredentialStore implements CredentialStore {
  private readonly entry = new AsyncEntry("ApplyFlow", "gmail-oauth-tokens", {
    linux: { store: "secret-service" },
  });

  read(): Promise<string | null> {
    return this.entry.getPassword();
  }

  write(value: string): Promise<void> {
    return this.entry.setPassword(value);
  }

  delete(): Promise<boolean> {
    return this.entry.deletePassword();
  }
}
