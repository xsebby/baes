import { requireNativeModule, requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

// Native audio bits (ios/): bass boost and the AirPlay picker. Missing in
// builds without the module (e.g. Expo Go): bass boost then does nothing and
// the AirPlay button renders nothing.

interface BaesAudioNative {
  setBassBoost(db: number): void;
}

let native: BaesAudioNative | null = null;
try {
  native = requireNativeModule<BaesAudioNative>('BaesAudio');
} catch {
  native = null;
}

export function setBassBoost(db: number) {
  native?.setBassBoost(db);
}

export const AirPlayButton: React.ComponentType<ViewProps> | null = native
  ? requireNativeView<ViewProps>('BaesAudio')
  : null;
