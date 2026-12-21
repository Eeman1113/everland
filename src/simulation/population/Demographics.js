// =====================================================================================================
// Demographics.js — who a resident *is* (age band & life situation), kept separate from what job they do.
// Brief §5: infants/toddlers 0–4 (with a caregiver), primary 5–11, secondary 12–17, college 18–24,
// working-age (employed / jobseeker / outside the labour force), caregivers, retirees, tourists.
// =====================================================================================================

export const STATUS = {
  infant: { label: 'Toddler (0–4)', size: 0.55, simulated: false },
  toddler: { label: 'Nursery child (3–4)', size: 0.58 },
  primary: { label: 'Primary pupil (5–11)', size: 0.66 },
  secondary: { label: 'Secondary pupil (12–17)', size: 0.84 },
  student: { label: 'University student (18–24)', size: 0.95 },
  employed: { label: 'Employed', size: 1 },
  jobseeker: { label: 'Jobseeker', size: 1 },
  caregiver: { label: 'Parent / caregiver (at home)', size: 1 },
  outside: { label: 'Outside the labour force', size: 1 },
  retiree: { label: 'Retiree', size: 0.95 },
  tourist: { label: 'Tourist', size: 1 },
  inCommuter: { label: 'Employed (lives off-island)', size: 1 },
};

/** Age band for an age in years. */
export function bandOf(age) {
  if (age < 3) return 'infant';
  if (age < 5) return 'toddler';
  if (age < 12) return 'primary';
  if (age < 18) return 'secondary';
  if (age < 25) return 'young';
  if (age < 67) return 'adult';
  return 'senior';
}

/** Non-job "occupation" objects, so every agent has an `occupation` with id/label (BeachLife & the UI read it). */
const pseudo = (id, label) => ({ id, label, sector: 'none', workplace: null, task: null, shifts: null, shift: null, work: null, uniform: null, visible: true });
export const STATUS_OCC = {
  infant: pseudo('toddler', 'Toddler'),
  toddler: pseudo('toddler', 'Nursery child'),
  primary: pseudo('pupil', 'Primary-school pupil'),
  secondary: pseudo('student', 'Secondary-school pupil'),
  student: pseudo('student', 'University student'),
  jobseeker: pseudo('jobseeker', 'Jobseeker'),
  caregiver: pseudo('homemaker', 'Parent / caregiver'),
  outside: pseudo('homemaker', 'Not in work (care / transition)'),
  retiree: pseudo('retiree', 'Retiree'),
  tourist: pseudo('visitor', 'Tourist'),
};

/** Public holidays (shops & rota services stay open; weekday-only workplaces and schools close). */
export const isHoliday = (day) => day % 28 === 14 || day % 91 === 45;
export const dowOf = (day) => day % 7; // 0 = Sunday (matches the rest of the simulation)
export const isWeekend = (day) => dowOf(day) === 0 || dowOf(day) === 6;
export const schoolDay = (day) => !isWeekend(day) && !isHoliday(day);

export const SCHOOL_HOURS = { toddler: [8.2, 16], primary: [8, 15], secondary: [8, 16], student: [9.5, 16.5] };
/** Where each learner goes (first kind that exists in the world wins; the community centre runs classes otherwise). */
export const SCHOOL_KIND = { toddler: ['nursery'], primary: ['school', 'centre'], secondary: ['school', 'centre'], student: ['university', 'library', 'centre'] };
