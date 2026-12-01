import 'dotenv/config';

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to run scenario seed in production environment');
}

const scenario = process.argv[2] ?? 'busy-friday';
console.log(`Scenario "${scenario}" full data hook ready (populated in P1-P6).`);
