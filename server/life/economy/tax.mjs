// economy/tax.mjs: Japanese payroll deductions, resident tax and National Health Insurance as pure functions.
// All amounts in yen. The formulas follow the statutes' structure; the rates are CONFIG values (several marked est).

const floor100 = (x) => Math.floor(x / 100) * 100;
const floor1000 = (x) => Math.floor(x / 1000) * 1000;

/** 給与所得控除後の金額 (employment income) for an annual salary S (2025 reform: minimum deduction ¥650k). */
export function employmentIncome(S) {
  S = Math.max(0, S);
  let ded;
  if (S <= 1900000) ded = 650000;
  else if (S <= 3600000) ded = S * 0.3 + 80000;
  else if (S <= 6600000) ded = S * 0.2 + 440000;
  else if (S <= 8500000) ded = S * 0.1 + 1100000;
  else ded = 1950000;
  return Math.max(0, Math.floor(S - ded));
}

/** Monthly income-tax withholding (甲欄, no dependents), NTA machine-calculation method. `S` = pay after social insurance. */
export function withholdingMonthly(S, W) {
  S = Math.max(0, Math.floor(S));
  let ded;
  if (S <= 135416) ded = 45834;
  else if (S <= 149999) ded = S * 0.4 - 8333;
  else if (S <= 299999) ded = S * 0.3 + 6667;
  else if (S <= 549999) ded = S * 0.2 + 36667;
  else if (S <= 708330) ded = S * 0.1 + 91667;
  else ded = 162500;
  const B = Math.max(0, Math.floor(S - Math.ceil(ded) - W.basicMonthly));
  let tax;
  if (B <= W.cap1) tax = B * W.rate1;
  else if (B <= W.cap2) tax = B * W.rate2 - W.sub2;
  else tax = B * W.rate3 - W.sub3;
  return Math.max(0, Math.round(tax / 10) * 10);
}

/** Annual income tax for a full payroll year (年末調整), single, no dependents: 5% band × 1.021 (reconstruction). */
export function annualIncomeTax(S, socialPaid, Y) {
  const taxable = floor1000(Math.max(0, employmentIncome(S) - Y.basicDeduction - socialPaid));
  return floor100(taxable * Y.rate);
}

/** Resident tax (住民税) for a fiscal year from the previous calendar year's salary. → { annual, parts } */
export function residentTaxAnnual(prevSalary, socialPaid, R) {
  const income = employmentIncome(prevSalary);
  if (income <= R.exemptIncome) return { annual: 0, parts: { income, exempt: true } };
  const taxable = floor1000(Math.max(0, income - R.basic - socialPaid));
  const incomePart = Math.max(0, floor100(taxable * R.rate) - R.adjust);
  return { annual: incomePart + R.perCapita, parts: { income, taxable, incomePart, perCapita: R.perCapita } };
}

/** Split an annual amount over n instalments: the first takes the remainder, the rest are floored to ¥100. */
export function instalments(annual, n) {
  if (n <= 0 || annual <= 0) return [];
  const each = floor100(annual / n);
  return [annual - each * (n - 1), ...Array(n - 1).fill(each)];
}

/** National Health Insurance for a fiscal year (Apr–Mar). `age` at the FY start; `fyStart` 'YYYY-04-01'. */
export function nhiAnnual(prevSalary, age, fyStart, N) {
  const base = Math.max(0, employmentIncome(prevSalary) - 430000);
  const part = (c) => Math.min(c.cap ?? Infinity, Math.round(base * c.rate) + c.perCapita + (c.perHousehold || 0));
  const parts = { base, medical: part(N.medical), support: part(N.support) };
  if (age >= N.care.ages[0] && age <= N.care.ages[1]) parts.care = part(N.care);
  if (N.kodomo && fyStart >= N.kodomo.from) parts.kodomo = Math.round(base * N.kodomo.rate) + N.kodomo.perCapita;
  const total = Object.entries(parts).filter(([k]) => k !== 'base').reduce((s, [, v]) => s + v, 0);
  return { annual: floor100(total), parts };
}
