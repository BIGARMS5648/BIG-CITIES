// Minimal typing for the parts of pngjs the asset tools use.
declare module 'pngjs' {
  export interface PNGData {
    width: number;
    height: number;
    data: Uint8Array;
  }
  export const PNG: {
    sync: {
      read(buffer: Uint8Array): PNGData;
      write(png: PNGData): Uint8Array;
    };
  };
}
