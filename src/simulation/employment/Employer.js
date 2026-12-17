// =====================================================================================================
// Employer.js — the business / public body behind one or more workplaces (Everland General Hospital,
// a shōtengai shop, a project studio, the municipal works department…): identity, roster, payroll and a
// coarse service-output counter (economy hook — deepened later).
// =====================================================================================================
export class Employer {
  constructor(id, name, sector) {
    this.id = id; this.name = name; this.sector = sector;
    this.workplaces = []; this.employees = [];
    this.output = 0;   // service units delivered (staff-hours on shift)
    this.payroll = 0;  // wage units per day
  }

  add(wp) { this.workplaces.push(wp); wp.employer = this; return this; }
  hire(a) { this.employees.push(a); this.payroll += a.job?.occ.wage ?? 2; }

  /** Who works today (array of agents), given the ShiftManager. */
  roster(shifts, day) { return this.employees.filter((a) => shifts.worksOn(a, day)); }
  /** On shift right now. */
  onShift() { return this.employees.filter((a) => a.onShift); }
}
