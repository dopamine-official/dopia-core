"use client";
import { useEffect, useRef } from "react";

/** Drawn larger than the largest place a still is shown (54px), for sharp screens. */
const STILL_PX = 160;

/**
 * A character thumbnail that does not move: its first frame, drawn once. Nothing stops an
 * `<img>` from playing an animated webp, and a canvas draws such an image as its first frame.
 */
export function StillImage({ src }: { src: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const context = ref.current?.getContext("2d");
      if (!context || !side) return;
      context.clearRect(0, 0, STILL_PX, STILL_PX);
      // A picture that is not square shows the square the `<img>` did: 75% across, centred down.
      context.drawImage(
        image,
        (image.naturalWidth - side) * 0.75,
        (image.naturalHeight - side) / 2,
        side,
        side,
        0,
        0,
        STILL_PX,
        STILL_PX,
      );
    };
    image.src = src;
    return () => {
      image.onload = null;
    };
  }, [src]);
  return <canvas ref={ref} width={STILL_PX} height={STILL_PX} aria-hidden />;
}
