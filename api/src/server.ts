import Stripe from 'stripe';
import OpenAI from 'openai';
import { connect } from './db.ts';
import { createApp } from './app.ts';

const env = process.env;
if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) throw new Error('Set JWT_SECRET to 32+ random characters (see .env.example)');

const { c } = await connect(env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/crewledger');
const app = createApp({
  c,
  secret: env.JWT_SECRET,
  appUrl: env.APP_URL ?? 'http://localhost:5173',
  stripe: env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null,
  webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  openai: env.OPENAI_API_KEY ? new OpenAI() : null,
});
const port = Number(env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`CrewLedger API on http://localhost:${port}`);
  console.log(`  Stripe: ${env.STRIPE_SECRET_KEY ? 'on' : 'off'}  OpenAI: ${env.OPENAI_API_KEY ? 'on' : 'off'}`);
});
