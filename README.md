# SavoryOps Server

Multi-tenant restaurant management **backend API** (Node.js, Express, MongoDB). Roles include admin, owner, employee, and customer flows (orders, menu, tables, subscriptions, and related features).

## Requirements

- **Node.js** 14+ and npm (see `package.json` `engines`)
- **MongoDB** (Atlas or self-hosted) — three logical databases via URIs below, plus tenant databases
- **Optional:** AWS (S3, Route 53) for file uploads and tenant DNS

## Quick start

1. Clone or unzip the project (do **not** include your real `.env` in redistributed ZIPs).
2. `cp .env.example .env` (Windows: `copy .env.example .env`) and edit `.env` with your values.
3. `npm install`
4. `npm run server` or `npm run dev` — listens on `PORT` from `.env`.

Health check: `GET /Status` → plain text confirming the backend is running.

## Environment variables

All keys are documented in **`.env.example`**. Minimum to run the API:

| Variable | Purpose |
|----------|---------|
| `ADMIN_DB_URL` | Mongoose connection string for the admin database |
| `MONGODB_EMPLOYEE_URI` | Employee app database |
| `MONGODB_CUSTOMER_URI` | Customer app database |
| `MONGODB_CONNECTION_STRING` | Base URI for tenant DBs (**must end with `/`**) |
| `JWT_KEY` | Secret for signing JWTs |

AWS and Route 53 variables are optional depending on which features you use.

## Production notes

- `npm start` uses **pm2-runtime** with `app.js` (see `package.json`).
- This repository may include **`.ebextensions`** and **`.platform`** for AWS Elastic Beanstalk; adjust to your hosting target if needed.

## Security and distribution (e.g. CodeCanyon)

- **Never** ship a real `.env`, API keys, JWT secrets, or production database URIs inside the buyer package.
- Ship **`.env.example`** only; buyers copy it to `.env` and fill in their own secrets.
- Before zipping for sale, search the tree for accidental keys and omit `node_modules` unless your listing explicitly includes it (buyers usually run `npm install`).

## License

See `package.json` field `license` (MIT as published in this project).
