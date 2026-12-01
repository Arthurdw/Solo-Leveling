import type { Ceremony } from "@/api/types"

// WebAuthn glue: turn webauthn-rs JSON options into browser options and the
// resulting credential back into JSON. Prefers the native JSON helpers and
// falls back to manual base64url (de)coding for older browsers.

type Json = Record<string, unknown>

export function b64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToB64url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  let bin = ""
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Drop `null` members: WebIDL dictionaries reject null for most members. */
function stripNulls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripNulls) as T
  if (value && typeof value === "object") {
    const out: Json = {}
    for (const [k, v] of Object.entries(value as Json)) {
      if (v !== null && v !== undefined) out[k] = stripNulls(v)
    }
    return out as T
  }
  return value
}

type PKCStatic = typeof PublicKeyCredential & {
  parseCreationOptionsFromJSON?: (o: unknown) => PublicKeyCredentialCreationOptions
  parseRequestOptionsFromJSON?: (o: unknown) => PublicKeyCredentialRequestOptions
}

function pkc(): PKCStatic | undefined {
  return typeof PublicKeyCredential === "undefined"
    ? undefined
    : (PublicKeyCredential as PKCStatic)
}

export function webauthnSupported(): boolean {
  return !!pkc() && !!navigator.credentials
}

export async function conditionalMediationAvailable(): Promise<boolean> {
  const P = pkc()
  if (!P || typeof P.isConditionalMediationAvailable !== "function") return false
  try {
    return await P.isConditionalMediationAvailable()
  } catch {
    return false
  }
}

function decodeDescriptors(list: unknown): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(list)) return undefined
  return list.map((d: Json) => ({
    ...(d as object),
    type: "public-key",
    id: b64urlToBytes(String(d.id)),
  })) as PublicKeyCredentialDescriptor[]
}

function creationOptions(json: Json): PublicKeyCredentialCreationOptions {
  const P = pkc()
  if (P?.parseCreationOptionsFromJSON) {
    try {
      return P.parseCreationOptionsFromJSON(json)
    } catch {
      // fall through to manual decoding
    }
  }
  const user = json.user as Json
  return {
    ...(json as object),
    challenge: b64urlToBytes(String(json.challenge)),
    user: { ...(user as object), id: b64urlToBytes(String(user.id)) },
    excludeCredentials: decodeDescriptors(json.excludeCredentials),
  } as unknown as PublicKeyCredentialCreationOptions
}

function requestOptions(json: Json): PublicKeyCredentialRequestOptions {
  const P = pkc()
  if (P?.parseRequestOptionsFromJSON) {
    try {
      return P.parseRequestOptionsFromJSON(json)
    } catch {
      // fall through
    }
  }
  return {
    ...(json as object),
    challenge: b64urlToBytes(String(json.challenge)),
    allowCredentials: decodeDescriptors(json.allowCredentials),
  } as unknown as PublicKeyCredentialRequestOptions
}

function credentialToJSON(cred: PublicKeyCredential): Json {
  const withJson = cred as unknown as { toJSON?: () => Json }
  if (typeof withJson.toJSON === "function") {
    try {
      return withJson.toJSON()
    } catch {
      // fall through
    }
  }
  const r = cred.response
  const response: Json = { clientDataJSON: bytesToB64url(r.clientDataJSON) }
  if ("attestationObject" in r) {
    const a = r as AuthenticatorAttestationResponse
    response.attestationObject = bytesToB64url(a.attestationObject)
    if (typeof a.getTransports === "function") response.transports = a.getTransports()
  } else {
    const a = r as AuthenticatorAssertionResponse
    response.authenticatorData = bytesToB64url(a.authenticatorData)
    response.signature = bytesToB64url(a.signature)
    if (a.userHandle) response.userHandle = bytesToB64url(a.userHandle)
  }
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response,
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
  }
}

export class PasskeyCancelled extends Error {
  constructor() {
    super("The passkey prompt was closed.")
    this.name = "PasskeyCancelled"
  }
}

function mapError(e: unknown): never {
  if (e instanceof DOMException) {
    if (e.name === "NotAllowedError" || e.name === "AbortError") throw new PasskeyCancelled()
    if (e.name === "InvalidStateError")
      throw new Error("This device already has a passkey for this account.")
  }
  throw e
}

export async function createPasskey(ceremony: Ceremony): Promise<Json> {
  const options = creationOptions(stripNulls(ceremony.options.publicKey))
  try {
    const cred = (await navigator.credentials.create({ publicKey: options })) as PublicKeyCredential | null
    if (!cred) throw new PasskeyCancelled()
    return credentialToJSON(cred)
  } catch (e) {
    mapError(e)
  }
}

export async function getPasskey(
  ceremony: Ceremony,
  opts: { conditional?: boolean; signal?: AbortSignal } = {},
): Promise<Json> {
  const options = requestOptions(stripNulls(ceremony.options.publicKey))
  const mediation = opts.conditional ? "conditional" : ceremony.options.mediation
  try {
    const cred = (await navigator.credentials.get({
      publicKey: options,
      ...(mediation ? { mediation } : {}),
      signal: opts.signal,
    })) as PublicKeyCredential | null
    if (!cred) throw new PasskeyCancelled()
    return credentialToJSON(cred)
  } catch (e) {
    mapError(e)
  }
}

/** A readable default name for a new passkey ("Chrome on Android"). */
export function defaultPasskeyName(): string {
  const ua = navigator.userAgent
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iOS"
      : /Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "this device"
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser"
  return `${browser} on ${os}`
}
