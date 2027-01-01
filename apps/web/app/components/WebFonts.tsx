import { useEffect, useRef, useState } from "react";
import { applyWebFonts, fontsFallbackInit } from "../lib/web-fonts";

export function WebFonts({ href }: { href: string }) {
  const link = useRef<HTMLLinkElement>(null);
  const [mounted, setMounted] = useState(false);
  // マウント直後の描き直しと、EarlyActions のやり直しを先に済ませる。
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted) setTimeout(() => link.current && void applyWebFonts(link.current));
  }, [mounted]);
  return (
    <>
      <link ref={link} rel="stylesheet" href={href} media="print" />
      <script dangerouslySetInnerHTML={{ __html: fontsFallbackInit }} />
      <noscript>
        <link rel="stylesheet" href={href} />
      </noscript>
    </>
  );
}
