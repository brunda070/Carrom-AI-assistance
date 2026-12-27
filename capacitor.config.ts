import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.carromai.assistant',
  appName: 'Carrom AI Assistant',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#081C15',
    allowMixedContent: false,
  },
  plugins: {
    Camera: {
      // Uses Android system Photo Picker / Camera intent without broad storage permissions
    },
  },
};

export default config;
