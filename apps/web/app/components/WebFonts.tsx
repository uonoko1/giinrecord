import { useEffect, useRef, useState } from "react";
import { applyWebFonts, FONTS_CSS_HREF, fontsFallbackInit } from "../lib/web-fonts";

export function WebFonts() {
  const link = useRef<HTMLLinkElement>(null);
  const [mounted, setMounted] = useState(false);
  // マウント直後の描き直しと、EarlyActions のやり直しを先に済ませる。
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted) setTimeout(() => link.current && void applyWebFonts(link.current));
  }, [mounted]);
  return (
    <>
      <link ref={link} rel="stylesheet" href={FONTS_CSS_HREF} media="print" />
      <script dangerouslySetInnerHTML={{ __html: fontsFallbackInit }} />
      <noscript>
        <link rel="stylesheet" href={FONTS_CSS_HREF} />
      </noscript>
    </>
  );
}
