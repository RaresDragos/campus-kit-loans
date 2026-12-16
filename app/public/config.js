// config.js - Settings for the web page.
//
// Empty values = local testing (API on the same server, simple test login).
// On AWS Amplify this file is REPLACED during the build (see amplify.yml)
// with your real values from the Amplify environment variables.
window.APP_CONFIG = {
  apiBase: '',          // e.g. 'https://d1234abcd.cloudfront.net'
  cognitoDomain: '',    // e.g. 'https://campus-kit.auth.eu-west-2.amazoncognito.com'
  cognitoClientId: '',  // e.g. '1abc2defgh3ijk4lmnop5qrst'
};
