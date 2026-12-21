"use client";
import dynamic from "next/dynamic";

/** Loaded only when a code is shown, so screens without one skip it. */
const QRCodeSVG = dynamic(() => import("qrcode.react").then((m) => m.QRCodeSVG), { ssr: false, loading: () => <div className="size-52" aria-hidden /> });

/** A QR code on white in both themes: phone cameras read dark on light. */
export function QrCode({ value, title }: { value: string; title: string }) {
  return (
    <div className="mx-auto rounded-lg bg-paper p-4">
      <QRCodeSVG value={value} size={208} marginSize={2} title={title} />
    </div>
  );
}
