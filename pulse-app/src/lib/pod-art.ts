import artPurple from "@/assets/pod-art/pod-purple.jpg";
import artAmber from "@/assets/pod-art/pod-amber.jpg";
import artGreen from "@/assets/pod-art/pod-green.jpg";

// A pod's stand-in picture when it has none of its own (Pods › Decorate): the illustration
// nearest its colour — purple, amber or green. Used by the Pods page and the Report's Best pod.
export function hueOf(hex: string): number | null {
  const v = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!v) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.12) return null;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
export const artFor = (color: string) => {
  const h = hueOf(color);
  return h == null ? artGreen : h >= 255 && h < 345 ? artPurple : h < 60 || h >= 345 ? artAmber : artGreen;
};
