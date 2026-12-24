import QRCode from "qrcode";

export interface AlgorandPayQrOptions {
  width?: number;
  margin?: number;
  errorCorrectionLevel?: "L" | "M" | "Q" | "H";
}

export interface AlgorandPayQrResult {
  qrSvg: string;
  qrDataUrl: string;
}

export async function generateAlgorandPayQr(
  uri: string,
  options: AlgorandPayQrOptions = {},
): Promise<AlgorandPayQrResult> {
  const width = options.width ?? 320;
  const margin = options.margin ?? 2;
  const errorCorrectionLevel = options.errorCorrectionLevel ?? "M";

  const [qrSvg, qrDataUrl] = await Promise.all([
    QRCode.toString(uri, {
      type: "svg",
      width,
      margin,
      errorCorrectionLevel,
    }),
    QRCode.toDataURL(uri, {
      width,
      margin,
      errorCorrectionLevel,
    }),
  ]);

  return { qrSvg, qrDataUrl };
}
