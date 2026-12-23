import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/** Najmniejszy zapis CBOR potrzebny do kluczy: liczby, bajty, teksty i mapy. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  const head = (major: number, length: number) => {
    if (length < 24) return Buffer.from([(major << 5) | length]);
    if (length < 256) return Buffer.from([(major << 5) | 24, length]);
    return Buffer.from([(major << 5) | 25, length >> 8, length & 0xff]);
  };
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  const entries = [...value].flatMap(([key, item]) => [cbor(key), cbor(item as Parameters<typeof cbor>[0])]);
  return Buffer.concat([head(5, value.size), ...entries]);
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();

interface CeremonyOptions {
  /** Adres strony wpisany przez przeglądarkę do podpisywanych danych. */
  origin?: string;
  rpId?: string;
  /** Czy urządzenie potwierdziło osobę (odcisk palca, twarz, PIN). */
  userVerified?: boolean;
}

/** Klucz dostępu w pamięci: robi to samo co przeglądarka z urządzeniem (WebAuthn, ES256, atestacja „none”). */
export class SoftwareKey {
  readonly id = randomBytes(16);
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;

  constructor(
    private readonly origin: string,
    private readonly rpId: string,
  ) {
    ({ privateKey: this.privateKey, publicKey: this.publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }));
  }

  private clientData(type: string, challenge: string, options: CeremonyOptions): Buffer {
    const origin = options.origin ?? this.origin;
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  private authenticatorData(attested: boolean, options: CeremonyOptions): Buffer {
    const flags = 0x01 | (options.userVerified === false ? 0 : 0x04) | (attested ? 0x40 : 0);
    // Licznik 0: klucze synchronizowane (iCloud, Google) go nie używają
    return Buffer.concat([sha256(options.rpId ?? this.rpId), Buffer.from([flags]), Buffer.alloc(4)]);
  }

  register(challenge: string, options: CeremonyOptions = {}) {
    const jwk = this.publicKey.export({ format: "jwk" });
    const coseKey = cbor(
      new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, "base64url")],
        [-3, Buffer.from(jwk.y!, "base64url")],
      ]),
    );
    const length = Buffer.from([0, this.id.length]);
    const authData = Buffer.concat([this.authenticatorData(true, options), Buffer.alloc(16), length, this.id, coseKey]);
    const attestation = cbor(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return this.credential({
      clientDataJSON: this.clientData("webauthn.create", challenge, options).toString("base64url"),
      attestationObject: attestation.toString("base64url"),
      transports: ["internal"],
    });
  }

  signIn(challenge: string, options: CeremonyOptions = {}) {
    const clientData = this.clientData("webauthn.get", challenge, options);
    const authData = this.authenticatorData(false, options);
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.privateKey);
    return this.credential({
      clientDataJSON: clientData.toString("base64url"),
      authenticatorData: authData.toString("base64url"),
      signature: signature.toString("base64url"),
    });
  }

  private credential<T>(response: T) {
    const id = this.id.toString("base64url");
    return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response };
  }
}
