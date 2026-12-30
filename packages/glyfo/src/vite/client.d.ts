declare module 'virtual:glyfo/fonts.css' {}

declare module 'virtual:glyfo/fonts.css?url' {
  const href: string;
  export default href;
}

declare module 'virtual:glyfo/manifest' {
  export type FontMimeType = 'font/woff2' | 'font/ttf' | 'font/otf';
  export type FontRole = 'single' | 'critical';

  export interface FontAsset {
    readonly family: string;
    readonly weight: string;
    readonly style: string;
    readonly role: FontRole;
    readonly href: string;
    readonly type: FontMimeType;
    readonly preload: boolean;
    readonly tags: readonly string[];
    readonly unicodeRange?: string;
  }

  export interface PreloadFilter {
    readonly family?: string | readonly string[];
    readonly weight?: string | number | readonly (string | number)[];
    readonly style?: string | readonly string[];
    readonly role?: FontRole | readonly FontRole[];
    readonly tag?: string | readonly string[];
    readonly preload?: 'configured' | 'all';
  }

  export interface FontPreloadLink {
    readonly rel: 'preload';
    readonly as: 'font';
    readonly href: string;
    readonly type: FontMimeType;
    readonly crossOrigin: 'anonymous';
  }

  export const fonts: readonly FontAsset[];
  export const cssHref: string | null;
  export const variables: Readonly<Record<string, `--${string}`>>;

  export function preloadLinks(filter?: PreloadFilter): FontPreloadLink[];
}
