const url = process.env.DATABASE_APP_URL ?? '';

if (!/\/[^/?]*_test(\?|$)/.test(url)) {
  throw new Error(
    'Refusing to run tests: DATABASE_APP_URL must point at a database whose name ends in _test',
  );
}
