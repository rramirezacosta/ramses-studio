export type StemName = 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano';
export type StandardStemName = (typeof import('./constants.js').STEM_NAMES)[number];
export interface StereoAudio {
  left: Float32Array;
  right?: Float32Array;
  sampleRate: number;
}

export type SeparationResult<S extends StemName = StandardStemName> = Record<S, StereoAudio>;

