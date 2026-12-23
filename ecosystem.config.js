module.exports = {
  apps: [{
    name: "savoryops-backend",
    script: "app.js",
    watch: false,
    ignore_watch: ["node_modules", "invoices"],
    env: {
      "NODE_ENV": "development",
    },
    env_production: {
      "NODE_ENV": "production",
    }
  }]
}