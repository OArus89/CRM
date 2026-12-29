// The bundle build (packaging/build-bundle.ts) replaces this identifier with the release version.
declare const __MOTOSERVICE_VERSION__: string | undefined;

/** The running release; 0.0.0-dev when the server runs from source. */
export const SERVER_VERSION: string =
  typeof __MOTOSERVICE_VERSION__ === 'string' ? __MOTOSERVICE_VERSION__ : '0.0.0-dev';
