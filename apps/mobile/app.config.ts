import type { ExpoConfig } from 'expo/config';

/**
 * Build variants (SCHO-265). eas.json sets APP_VARIANT per build profile; local `expo start` and
 * `expo run:*` default to development, so only an EAS production build carries the store identity.
 * Dev and preview builds have their own iOS bundle ID and Android package, so they install beside
 * the store app and are signed with their own credentials. mobile.educateos.io lists every
 * identifier in its apple-app-site-association and assetlinks.json (sites/educateos-mobile-links).
 */
export const VARIANTS = {
  development: { id: 'com.gmacko.educateos.dev', name: 'EducateOS Dev' },
  preview: { id: 'com.gmacko.educateos.preview', name: 'EducateOS Preview' },
  production: { id: 'io.educateos.mobile', name: 'EducateOS' },
} as const;
export type AppVariant = keyof typeof VARIANTS;

const VARIANT_ICONS: Record<AppVariant, string> = {
  development: './assets/icon-dev.png',
  preview: './assets/icon-preview.png',
  production: './assets/icon.png',
};

export function appVariant(value = process.env.APP_VARIANT): AppVariant {
  const variant = value || 'development';
  if (!Object.hasOwn(VARIANTS, variant)) throw new Error(`APP_VARIANT must be one of ${Object.keys(VARIANTS).join(', ')}.`);
  return variant as AppVariant;
}

const CAMERA_USAGE = "Scan your school's QR code to connect this phone, and attach photos of your own schoolwork when you choose to.";
/**
 * Recording is only ever started by the student, for an activity step that asks for their voice
 * (SCHO-342). Every plugin that touches the microphone gets the same description: one given `false`
 * would delete the iOS key, or block Android's RECORD_AUDIO, for the whole app.
 */
const MICROPHONE_USAGE = 'Record your voice when an activity asks you to tell or read something.';

export const appConfig = (variant: AppVariant): ExpoConfig => ({
  name: VARIANTS[variant].name,
  slug: 'educateos-mobile',
  owner: 'gmacko',
  version: '0.1.0',
  scheme: 'educateos',
  // Native only: expo-router would otherwise add a web target (and need react-native-web).
  platforms: ['ios', 'android'],
  orientation: 'default',
  // Light and dark palettes (src/theme.ts); the person can override the system under Me.
  userInterfaceStyle: 'automatic',
  backgroundColor: '#F6F8FC',
  // The EducateOS mark on its brand blue #0035D3 (SCHO-268). iOS masks the full-bleed square itself.
  // Dev and preview builds get their own icon so they are easy to tell apart from the store app.
  icon: VARIANT_ICONS[variant],
  ios: {
    // Production also gets a dark-appearance icon (iOS 18+); dev and preview keep their single icon.
    ...(variant === 'production' ? { icon: { light: './assets/icon.png', dark: './assets/icon-dark.png' } } : {}),
    bundleIdentifier: VARIANTS[variant].id,
    supportsTablet: true,
    associatedDomains: ['applinks:mobile.educateos.io', 'webcredentials:mobile.educateos.io'],
    infoPlist: {
      NSFaceIDUsageDescription: 'Confirm access to your EducateOS school account.',
      NSCameraUsageDescription: CAMERA_USAGE,
      NSMicrophoneUsageDescription: MICROPHONE_USAGE,
      NSPhotoLibraryUsageDescription: 'Choose photos to attach to your work.',
      // Only standard, exempt encryption (HTTPS, platform crypto), so uploads skip the export question.
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: VARIANTS[variant].id,
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/monochrome-icon.png',
      backgroundColor: '#0035D3',
    },
    intentFilters: [{
      action: 'VIEW',
      data: [{ scheme: 'https', host: 'mobile.educateos.io', pathPrefix: '/oauthredirect' },
        { scheme: 'https', host: 'mobile.educateos.io', pathPrefix: '/authpopup' },
        { scheme: 'https', host: 'mobile.educateos.io', pathPrefix: '/enroll' },
        { scheme: 'https', host: 'mobile.educateos.io', pathPrefix: '/pair-phone' },
        { scheme: 'https', host: 'mobile.educateos.io', path: '/j' }],
      category: ['BROWSABLE', 'DEFAULT'],
      autoVerify: true,
    }],
    permissions: ['android.permission.RECORD_AUDIO'],
  },
  plugins: [
    'expo-router',
    ['expo-secure-store', { configureAndroidBackup: true }],
    // The camera never records video, so it adds no microphone permission of its own.
    ['expo-camera', { cameraPermission: CAMERA_USAGE, microphonePermission: MICROPHONE_USAGE, recordAudioAndroid: false }],
    // Photos of schoolwork for evidence and image assignments (SCHO-272).
    ['expo-image-picker', {
      photosPermission: 'Choose photos to attach to your work.', cameraPermission: CAMERA_USAGE, microphonePermission: MICROPHONE_USAGE,
    }],
    // Voice recordings for activity steps (SCHO-342): foreground only, no background audio service.
    ['expo-audio', { microphonePermission: MICROPHONE_USAGE, recordAudioAndroid: true,
      enableBackgroundPlayback: false, enableBackgroundRecording: false }],
    ['expo-local-authentication', { faceIDPermission: 'Confirm access to your EducateOS school account.' }],
    ['expo-notifications', { icon: './assets/notification-icon.png', color: '#0035D3' }],
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 200, resizeMode: 'contain',
      backgroundColor: '#c6e5fc', dark: { image: './assets/splash-icon-dark.png', backgroundColor: '#020d2e' } }],
  ],
  experiments: { tsconfigPaths: true },
  extra: {
    mobileCallbackOrigin: 'https://mobile.educateos.io',
    // "Find my school" (src/directory.ts): off until the educateos.io directory is live.
    schoolDirectory: { enabled: false, url: 'https://educateos.io/api/schools/search' },
    eas: { projectId: '4bb5e5bd-0dbb-453e-843b-1c96c4307851' },
  },
});

export default appConfig(appVariant());
