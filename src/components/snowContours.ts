/* Top edge of each Explore 3D icon, measured from the PNGs (assets/icons/3d_*.png):
   33 columns across the image, value = first solid pixel as a fraction of its height
   (null = no body in that column). Sparkles and notes are skipped. Regenerate if an icon changes. */
export const ICON_TOPS: Record<string, (number | null)[]> = {
  events: [null,null,null,null,null,null,0.172,0.148,0.141,0.137,0.133,0.129,0.125,0.121,0.117,0.113,0.109,0.105,0.117,0.125,0.137,0.148,0.172,0.527,0.477,0.328,0.297,0.281,0.285,0.309,null,null,null],
  contests: [null,null,null,0.234,0.203,0.191,0.188,0.195,0.164,0.129,0.109,0.102,0.094,0.086,0.086,0.082,0.082,0.082,0.086,0.086,0.094,0.098,0.113,0.133,0.176,0.191,0.184,0.191,0.207,0.234,null,null,null],
  academy: [null,null,0.656,0.645,0.328,0.305,0.289,0.27,0.254,0.234,0.219,0.199,0.184,0.164,0.148,0.133,0.125,0.133,0.148,0.164,0.18,0.199,0.215,0.23,0.246,0.266,0.113,0.297,0.32,0.488,0.398,null,null],
  shop: [null,null,null,null,null,0.336,0.332,0.148,0.125,0.113,0.074,0.055,0.055,0.066,0.098,0.219,0.273,0.254,0.164,0.117,0.117,0.125,0.137,0.152,0.18,0.301,0.066,0.086,0.227,null,null,null,null],
};
