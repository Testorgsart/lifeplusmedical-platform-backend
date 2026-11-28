// pm2 start ecosystem.config.cjs --env production
module.exports = {
  apps: [{
    name: 'lifeplus-api',
    script: 'dist/index.js',
    instances: 1, // single instance: the reminder scheduler runs in-process
    env_production: { NODE_ENV: 'production' },
  }],
};
