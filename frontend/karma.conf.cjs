module.exports = function configureKarma(config) {
  config.set({
    basePath: '',
    frameworks: ['jasmine'],
    plugins: [
      require('karma-jasmine'),
      require('karma-chrome-launcher'),
    ],
    reporters: ['progress'],
    browsers: ['ChromeHeadless'],
    hostname: '127.0.0.1',
    listenAddress: '127.0.0.1',
    restartOnFileChange: true,
  });
};
