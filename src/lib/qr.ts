import QRCode from "qrcode";

export async function qrDataUrl(value: string, size = 160): Promise<string> {
  return QRCode.toDataURL(value, { width: size, margin: 1, errorCorrectionLevel: "M" });
}

export function verifyUrl(
  kind: "receipt" | "invoice",
  identifier: string,
  verificationToken?: string | null,
): string {
  const base = typeof window !== "undefined" ? window.location.origin : "";
  const tokenOrNumber = verificationToken && verificationToken.trim() ? verificationToken.trim() : identifier;
  return `${base}/verify/${kind}/${encodeURIComponent(tokenOrNumber)}`;
}
