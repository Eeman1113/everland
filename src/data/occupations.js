// =====================================================================================================
// occupations.js — every job in everland (brief §4A–4D + the town's existing roles).
//
// An occupation is a *job definition*, never a person: demographics (child, student, retiree, caregiver,
// tourist…) live in src/simulation/population/Demographics.js. Each definition (see INFRA_CONTRACT.md):
//   id          stable id (persisted in deterministic job ids — never rename)
//   label       display label
//   sector      grouping for the census / UI
//   workplace   facility kind (world.pois[kind], from the infrastructure registry) or an existing POI kind:
//               factory (real factories) | project (project/studio buildings) | shop | food | cafe | station |
//               centre | garden | park | shrine | square | lifeguardTower | beachKiosk | commute (out of town)
//               A kind with no POI simply offers 0 slots: nobody is ever hired into an empty workplace.
//   shifts      [[start, end], …] in hours (end < start = crosses midnight); workers are spread over them
//   days        'weekdays' Mon–Fri · 'six' Mon–Sat · 'all' open daily, each worker 5 days · 'rota' 24/7 rota (5 on / 2 off,
//               staggered) · 'events' Thu–Sun
//   minAge      youngest legal employee
//   task        behaviour while on shift (ShiftManager): desk | counter | serve | patrol | drive | standby | teach |
//               care | maintain | clean | dock | stock | guard | coach | perform | garden | lifeguard | kiosk | commute
//   uniform     { color, secondary?, accessory? } — body tint + optional hat (cap | hardhat | helmet | toque)
//   visible     true when the job is mostly done outdoors / in view (desk & care workers are mostly inside)
//   per / max   job slots per workplace POI and the town-wide cap (facility capacity.staff scales `per`)
//   vehicleRole crew role handed to the vehicles agent (see contract "People-agent API")
//   respond     incident types this job answers ('medical' | 'fire' | 'police')
// =====================================================================================================

// shift templates
const OFFICE = [[8.5, 17.5]];
const DAY = [[8, 17]];
const EARLY = [[6, 14]];
const ROTA3 = [[7, 15], [15, 23], [23, 7]];
const ROTA2 = [[7, 19], [19, 7]];
const RETAIL = [[8.5, 17], [13, 21.5]];
const HOSP = [[7, 15.5], [14.5, 23]];
const SCHOOL = [[7.75, 16.25]];
const NURSERY = [[7.5, 16], [10, 18.5]];
const NIGHTDEPOT = [[5.5, 13.5], [13, 21]];
const TRANSIT = [[5.5, 14], [13.5, 22.5]];

// uniforms: body tint (skin & face untouched) + an optional hat
const U = {
  medWhite: { color: '#f3f5f7', secondary: '#b9c7d3' },
  doctor: { color: '#f6f7f8', secondary: '#4a5a72' },
  surgeon: { color: '#4f9c97', secondary: '#3c7f7b', accessory: 'cap' },
  nurse: { color: '#ffffff', secondary: '#e9eef3' },
  scrubs: { color: '#7fb6d6', secondary: '#5e93b3' },
  paramedic: { color: '#9cb7d4', secondary: '#33415c', accessory: 'helmet' },
  hospService: { color: '#8ea7a2', secondary: '#5f7772' },
  police: { color: '#1f2d4f', secondary: '#141c33', accessory: 'cap' },
  policeDesk: { color: '#2b3b63', secondary: '#1a2340' },
  traffic: { color: '#c8d84a', secondary: '#1f2d4f', accessory: 'cap' },
  security: { color: '#3b3f48', secondary: '#22252b', accessory: 'cap' },
  fire: { color: '#c7a75b', secondary: '#b8302a', accessory: 'helmet' },
  fireDesk: { color: '#8a2a24', secondary: '#3b2a25' },
  teacher: { color: '#6f86ad', secondary: '#3e4a63' },
  nursery: { color: '#f4a9c4', secondary: '#7a8fb0' },
  schoolStaff: { color: '#8e9a6c', secondary: '#4f5640' },
  coach: { color: '#2f6fd1', secondary: '#f4f1ea', accessory: 'cap' },
  civic: { color: '#4a5160', secondary: '#2b2f38' },
  mayor: { color: '#2a2d36', secondary: '#1b1d23' },
  utility: { color: '#e07a2a', secondary: '#3e4553', accessory: 'hardhat' },
  control: { color: '#5b6f86', secondary: '#2f3a48' },
  water: { color: '#2f7fb8', secondary: '#24415e', accessory: 'hardhat' },
  sanitation: { color: '#2f8f5b', secondary: '#20503a', accessory: 'cap' },
  hiVis: { color: '#d9e021', secondary: '#3a3f4a', accessory: 'hardhat' },
  hiVisOrange: { color: '#f08a24', secondary: '#3a3f4a', accessory: 'hardhat' },
  warehouse: { color: '#f08a24', secondary: '#34383f' },
  port: { color: '#2b5f9e', secondary: '#1f2b3d', accessory: 'hardhat' },
  ferry: { color: '#f4f1ea', secondary: '#1f2d4f', accessory: 'cap' },
  market: { color: '#d8452f', secondary: '#3b3f48' },
  hotel: { color: '#6b2f3f', secondary: '#2d1c22' },
  housekeeping: { color: '#a7c4c2', secondary: '#5f7a78' },
  chef: { color: '#f7f7f5', secondary: '#33343a', accessory: 'toque' },
  waiter: { color: '#2e2f35', secondary: '#f4f1ea' },
  beach: { color: '#2fb0c2', secondary: '#f4f1ea', accessory: 'cap' },
  lifeguard: { color: '#e33b2f', secondary: '#f2c14e', accessory: 'cap' },
  rail: { color: '#26457a', secondary: '#1a2238', accessory: 'cap' },
  tram: { color: '#2e6f6a', secondary: '#1d3d3a', accessory: 'cap' },
  railWork: { color: '#f08a24', secondary: '#26457a', accessory: 'hardhat' },
  factory: { color: '#3d6fb0', secondary: '#263f63' },
  factoryLead: { color: '#5d7896', secondary: '#2f3d4f', accessory: 'hardhat' },
  welder: { color: '#5b5b5b', secondary: '#3a3a3a', accessory: 'helmet' },
  qc: { color: '#f1f3f5', secondary: '#3d6fb0' },
  build: { color: '#d9e021', secondary: '#6b5a3e', accessory: 'hardhat' },
  painter: { color: '#f4f1ea', secondary: '#c9c3b6', accessory: 'cap' },
  architect: { color: '#3a3d45', secondary: '#25272d' },
  library: { color: '#7a6a8c', secondary: '#3f3848' },
  museum: { color: '#3c4d5e', secondary: '#20262f' },
  gym: { color: '#e2374f', secondary: '#202228' },
  ground: { color: '#4d7f3a', secondary: '#3b3326', accessory: 'cap' },
  event: { color: '#1e1e24', secondary: '#1e1e24' },
  shrine: { color: '#f4f1ea', secondary: '#c8322b' },
  shop: { color: '#3e6e8e', secondary: '#33343a' },
  cook: { color: '#f4f1ea', secondary: '#33343a', accessory: 'toque' },
  cafe: { color: '#6b4a32', secondary: '#33343a' },
  station: { color: '#26457a', secondary: '#1a2238', accessory: 'cap' },
  gardener: { color: '#6b8f3a', secondary: '#4a3b2a', accessory: 'cap' },
};

const J = (id, label, sector, workplace, task, o = {}) => ({
  id, label, sector, workplace, task,
  shifts: o.shifts || OFFICE, days: o.days || 'weekdays', minAge: o.minAge ?? 18,
  uniform: o.u ? U[o.u] : null, visible: o.visible ?? VISIBLE_TASKS.has(task),
  per: o.per ?? 1, max: o.max ?? Infinity, vehicleRole: o.vehicle || null, respond: o.respond || null,
  special: o.special || null, model: o.model || null, wage: o.wage ?? 2,
});
const VISIBLE_TASKS = new Set(['counter', 'serve', 'patrol', 'drive', 'standby', 'maintain', 'clean', 'dock', 'stock', 'guard', 'coach', 'perform', 'garden', 'lifeguard', 'kiosk']);

export const SECTOR_LABEL = {
  health: 'Healthcare', police: 'Police & public safety', fire: 'Fire & rescue', education: 'School & childcare',
  civic: 'Municipal & civic', utilities: 'Energy, water & sanitation', logistics: 'Warehouse, port & supply chain',
  retail: 'Supermarket & retail', hospitality: 'Hotel, hospitality & tourism', transit: 'Transit, rail & tram',
  industry: 'Industry, construction & maintenance', culture: 'Culture & neighbourhood', town: 'Town shops & studios',
};

export const OCCUPATIONS = [
  // ---------------------------------------------------------------- 4A healthcare / hospital / clinic
  J('hospitalAdmin', 'Hospital administrator', 'health', 'hospital', 'desk', { u: 'doctor', wage: 4 }),
  J('gp', 'General practitioner', 'health', 'clinic', 'care', { u: 'doctor', shifts: [[8.5, 18]], days: 'six', per: 2, wage: 5 }),
  J('emergencyPhysician', 'Emergency physician', 'health', 'hospital', 'care', { u: 'doctor', shifts: ROTA2, days: 'rota', per: 2, respond: 'medical', wage: 5 }),
  J('surgeon', 'Surgeon', 'health', 'hospital', 'care', { u: 'surgeon', shifts: [[7.5, 17.5]], days: 'rota', wage: 6 }),
  J('specialist', 'Specialist doctor', 'health', 'hospital', 'care', { u: 'doctor', wage: 5 }),
  J('nurse', 'Registered nurse', 'health', 'hospital', 'care', { u: 'nurse', shifts: ROTA3, days: 'rota', per: 6, wage: 3 }),
  J('clinicNurse', 'Clinic nurse', 'health', 'clinic', 'care', { u: 'nurse', shifts: [[8.5, 18]], days: 'six', wage: 3 }),
  J('nursingAssistant', 'Nursing assistant', 'health', 'hospital', 'care', { u: 'scrubs', shifts: ROTA3, days: 'rota', per: 3 }),
  J('paramedic', 'Paramedic', 'health', 'hospital', 'drive', { u: 'paramedic', shifts: ROTA2, days: 'rota', per: 2, vehicle: 'ambulance', respond: 'medical', wage: 3 }),
  J('emt', 'Emergency medical technician', 'health', 'hospital', 'drive', { u: 'paramedic', shifts: ROTA2, days: 'rota', per: 2, vehicle: 'ambulance', respond: 'medical' }),
  J('pharmacist', 'Pharmacist', 'health', 'pharmacy', 'counter', { u: 'medWhite', shifts: [[9, 19]], days: 'all', per: 2, visible: false, wage: 4 }),
  J('labTech', 'Medical laboratory technologist', 'health', 'hospital', 'desk', { u: 'medWhite', shifts: HOSP, days: 'rota' }),
  J('radiographer', 'Radiographer', 'health', 'hospital', 'care', { u: 'scrubs', shifts: HOSP, days: 'rota' }),
  J('physio', 'Physiotherapist', 'health', 'hospital', 'care', { u: 'scrubs' }),
  J('hospitalReceptionist', 'Hospital receptionist', 'health', 'hospital', 'counter', { u: 'hospService', shifts: ROTA3, days: 'rota', per: 3, visible: false }),
  J('recordsClerk', 'Medical records clerk', 'health', 'hospital', 'desk', { u: 'hospService' }),
  J('wardClerk', 'Ward clerk', 'health', 'hospital', 'desk', { u: 'hospService', shifts: HOSP, days: 'rota' }),
  J('porter', 'Hospital porter', 'health', 'hospital', 'stock', { u: 'hospService', shifts: ROTA3, days: 'rota' }),
  J('hospitalCleaner', 'Hospital cleaner', 'health', 'hospital', 'clean', { u: 'housekeeping', shifts: [[5.5, 13.5], [18, 2]], days: 'rota' }),
  J('hospitalCook', 'Hospital cook / catering worker', 'health', 'hospital', 'stock', { u: 'chef', shifts: [[5.5, 14], [11, 19.5]], days: 'rota' }),
  J('clinicReceptionist', 'Clinic receptionist', 'health', 'clinic', 'counter', { u: 'hospService', shifts: [[8, 18.5]], days: 'six', visible: false }),

  // ---------------------------------------------------------------- 4A police / public safety
  J('patrolOfficer', 'Police patrol officer', 'police', 'policeStation', 'patrol', { u: 'police', shifts: ROTA3, days: 'rota', per: 4, respond: 'police', wage: 3 }),
  J('communityOfficer', 'Community police officer', 'police', 'policeBox', 'guard', { u: 'police', shifts: [[8, 17], [16, 24]], days: 'rota', per: 2, respond: 'police' }),
  J('detective', 'Detective / investigator', 'police', 'policeStation', 'desk', { u: 'policeDesk', shifts: [[9, 18.5]], days: 'rota', wage: 4 }),
  J('trafficOfficer', 'Traffic police officer', 'police', 'policeStation', 'drive', { u: 'traffic', shifts: [[7, 15.5], [15, 23.5]], days: 'rota', per: 2, vehicle: 'police', respond: 'police' }),
  J('policeDispatcher', 'Police dispatcher', 'police', 'policeStation', 'desk', { u: 'policeDesk', shifts: ROTA3, days: 'rota', per: 3 }),
  J('policeAdmin', 'Police station administrator', 'police', 'policeStation', 'desk', { u: 'policeDesk' }),
  J('forensicTech', 'Evidence / forensic technician', 'police', 'policeStation', 'desk', { u: 'medWhite' }),
  J('securityGuard', 'Private security guard', 'police', 'warehouse', 'guard', { u: 'security', shifts: [[18, 6], [6, 18]], days: 'rota', per: 2 }),

  // ---------------------------------------------------------------- 4A fire / rescue
  J('firefighter', 'Firefighter', 'fire', 'fireStation', 'standby', { u: 'fire', shifts: ROTA2, days: 'rota', per: 4, vehicle: 'fireEngine', respond: 'fire', wage: 3 }),
  J('crewLeader', 'Fire station officer / crew leader', 'fire', 'fireStation', 'standby', { u: 'fire', shifts: ROTA2, days: 'rota', vehicle: 'fireEngine', respond: 'fire', wage: 4 }),
  J('fireDispatcher', 'Fire dispatcher', 'fire', 'fireStation', 'desk', { u: 'fireDesk', shifts: ROTA3, days: 'rota', per: 3 }),
  J('fireInspector', 'Fire-prevention inspector', 'fire', 'fireStation', 'maintain', { u: 'fireDesk', wage: 3 }),
  J('rescueTech', 'Search-and-rescue technician', 'fire', 'fireStation', 'standby', { u: 'fire', shifts: ROTA2, days: 'rota', respond: 'fire' }),
  J('applianceMechanic', 'Fire-appliance mechanic', 'fire', 'fireStation', 'stock', { u: 'utility', shifts: DAY }),

  // ---------------------------------------------------------------- 4A school / childcare
  J('principal', 'School principal', 'education', 'school', 'desk', { u: 'teacher', shifts: [[7.5, 17.5]], wage: 4 }),
  J('primaryTeacher', 'Primary teacher', 'education', 'school', 'teach', { u: 'teacher', shifts: SCHOOL, per: 3, wage: 3 }),
  J('secondaryTeacher', 'Secondary teacher', 'education', 'school', 'teach', { u: 'teacher', shifts: SCHOOL, per: 3, wage: 3 }),
  J('teachingAssistant', 'Teaching assistant', 'education', 'school', 'teach', { u: 'teacher', shifts: SCHOOL, per: 2 }),
  J('earlyEducator', 'Nursery / early-childhood educator', 'education', 'nursery', 'teach', { u: 'nursery', shifts: NURSERY, per: 2 }),
  J('childcareAssistant', 'Childcare assistant', 'education', 'nursery', 'teach', { u: 'nursery', shifts: NURSERY, per: 2 }),
  J('schoolAdmin', 'School administrator', 'education', 'school', 'desk', { u: 'schoolStaff' }),
  J('counsellor', 'School counsellor', 'education', 'school', 'desk', { u: 'teacher' }),
  J('schoolNurse', 'School nurse', 'education', 'school', 'care', { u: 'nurse', shifts: SCHOOL }),
  J('schoolLibrarian', 'School librarian', 'education', 'school', 'desk', { u: 'library', shifts: SCHOOL }),
  J('caretaker', 'School caretaker / cleaner', 'education', 'school', 'clean', { u: 'schoolStaff', shifts: [[6.5, 15], [14, 21]] }),
  J('sportsCoach', 'Sports coach', 'education', 'school', 'coach', { u: 'coach', shifts: [[9, 18]] }),
  J('lecturer', 'University lecturer', 'education', 'university', 'teach', { u: 'teacher', shifts: [[9, 18]], per: 3, wage: 4 }),
  J('researcher', 'University researcher', 'education', 'university', 'desk', { shifts: [[9.5, 19]], per: 2, wage: 3 }),
  J('universityAdmin', 'University administrator', 'education', 'university', 'desk', { u: 'civic' }),

  // ---------------------------------------------------------------- 4A municipal / civic
  J('mayor', 'Mayor', 'civic', 'cityHall', 'desk', { u: 'mayor', shifts: [[8.5, 19]], max: 1, special: 'named', wage: 6 }),
  J('councillor', 'Town councillor', 'civic', 'cityHall', 'desk', { u: 'mayor', shifts: [[9.5, 16.5]], per: 3, max: 3, special: 'named', wage: 4 }),
  J('municipalAdmin', 'Municipal administrator', 'civic', 'cityHall', 'desk', { u: 'civic', per: 2 }),
  J('counterClerk', 'Public-service counter clerk', 'civic', 'cityHall', 'counter', { u: 'civic', per: 2, visible: false }),
  J('urbanPlanner', 'Urban planner', 'civic', 'cityHall', 'desk', { u: 'civic', wage: 3 }),
  J('buildingInspector', 'Building inspector', 'civic', 'cityHall', 'maintain', { u: 'civic', wage: 3 }),
  J('permitOfficer', 'Permit / licensing officer', 'civic', 'cityHall', 'counter', { u: 'civic', visible: false }),
  J('taxClerk', 'Tax / revenue clerk', 'civic', 'cityHall', 'desk', { u: 'civic' }),
  J('legalOfficer', 'Municipal legal officer', 'civic', 'cityHall', 'desk', { u: 'mayor', wage: 4 }),
  J('liaisonOfficer', 'Public information / community liaison officer', 'civic', 'cityHall', 'patrol', { u: 'civic' }),
  J('worksManager', 'Municipal works manager', 'civic', 'municipalWorks', 'desk', { u: 'utility', wage: 3 }),

  // ---------------------------------------------------------------- 4B energy / water / sanitation
  J('substationTech', 'Electrical substation technician', 'utilities', 'substation', 'maintain', { u: 'utility', shifts: [[7, 16], [16, 24]], days: 'rota' }),
  J('gridOperator', 'Grid control-room operator', 'utilities', 'substation', 'desk', { u: 'control', shifts: ROTA3, days: 'rota', per: 3 }),
  J('powerOperator', 'Power-plant operator', 'utilities', 'powerPlant', 'desk', { u: 'control', shifts: ROTA3, days: 'rota', per: 3 }),
  J('electrician', 'Electrician', 'utilities', 'municipalWorks', 'maintain', { u: 'utility', shifts: DAY, per: 2 }),
  J('waterOperator', 'Water-treatment plant operator', 'utilities', 'waterPlant', 'desk', { u: 'water', shifts: ROTA3, days: 'rota', per: 3 }),
  J('waterLabTech', 'Water-quality laboratory technician', 'utilities', 'waterPlant', 'desk', { u: 'medWhite' }),
  J('waterNetworkTech', 'Water-network technician', 'utilities', 'waterPlant', 'maintain', { u: 'water', shifts: DAY }),
  J('plumber', 'Plumber / pipefitter', 'utilities', 'municipalWorks', 'maintain', { u: 'water', shifts: DAY }),
  J('wastewaterOperator', 'Wastewater-treatment operator', 'utilities', 'wastewaterPlant', 'desk', { u: 'water', shifts: ROTA3, days: 'rota', per: 3 }),
  J('sewerWorker', 'Sewer-network maintenance worker', 'utilities', 'wastewaterPlant', 'maintain', { u: 'hiVisOrange', shifts: DAY }),
  J('garbageCollector', 'Garbage collection worker', 'utilities', 'wasteDepot', 'drive', { u: 'sanitation', shifts: [[5.5, 13.5]], days: 'six', per: 3, vehicle: 'garbage' }),
  J('streetCleaner', 'Street cleaner', 'utilities', 'municipalWorks', 'clean', { u: 'sanitation', shifts: [[5.5, 13.5], [13, 21]], days: 'all', per: 3, vehicle: null }),
  J('recyclingSorter', 'Recycling sorter / materials-recovery worker', 'utilities', 'wasteDepot', 'stock', { u: 'hiVisOrange', shifts: DAY, days: 'six', per: 2 }),
  J('wasteSupervisor', 'Waste-facility supervisor', 'utilities', 'wasteDepot', 'desk', { u: 'sanitation', shifts: DAY, days: 'six' }),
  J('hazwasteTech', 'Hazardous-waste technician', 'utilities', 'wasteDepot', 'maintain', { u: 'hiVis', shifts: DAY }),

  // ---------------------------------------------------------------- 4B warehouse / port / supply chain
  J('warehouseManager', 'Warehouse manager', 'logistics', 'warehouse', 'desk', { u: 'warehouse', wage: 3 }),
  J('inventoryController', 'Inventory controller', 'logistics', 'warehouse', 'desk', { u: 'warehouse' }),
  J('forkliftOperator', 'Forklift operator', 'logistics', 'warehouse', 'dock', { u: 'hiVisOrange', shifts: NIGHTDEPOT, days: 'six', per: 2 }),
  J('pickerPacker', 'Warehouse picker / packer', 'logistics', 'warehouse', 'stock', { u: 'warehouse', shifts: NIGHTDEPOT, days: 'six', per: 2 }),
  J('loadingCrew', 'Loading / unloading crew', 'logistics', 'warehouse', 'dock', { u: 'hiVisOrange', shifts: NIGHTDEPOT, days: 'six', per: 2 }),
  J('dcSupervisor', 'Distribution-centre supervisor', 'logistics', 'warehouse', 'dock', { u: 'warehouse', max: 2 }),
  J('supplyPlanner', 'Supply-chain planner', 'logistics', 'warehouse', 'desk', { max: 2 }),
  J('freightDispatcher', 'Freight dispatcher', 'logistics', 'warehouse', 'desk', { u: 'warehouse', shifts: [[5.5, 14], [13, 21.5]], days: 'six' }),
  J('truckDriver', 'Truck driver', 'logistics', 'warehouse', 'drive', { u: 'warehouse', shifts: [[5, 13], [12, 20]], days: 'six', per: 2, vehicle: 'freight' }),
  J('deliveryDriver', 'Delivery van driver', 'logistics', 'warehouse', 'drive', { u: 'warehouse', shifts: [[7, 16]], days: 'six', vehicle: 'delivery' }),
  J('harbourWorker', 'Port / harbour worker', 'logistics', 'port', 'dock', { u: 'port', shifts: [[6, 14.5], [14, 22.5]], days: 'all', per: 2 }),
  J('cargoHandler', 'Cargo handler', 'logistics', 'port', 'dock', { u: 'port', shifts: [[6, 14.5], [14, 22.5]], days: 'six', per: 2 }),
  J('craneOperator', 'Crane operator', 'logistics', 'port', 'dock', { u: 'port', shifts: [[6, 14.5], [14, 22.5]], days: 'six' }),
  J('customsClerk', 'Customs / freight documentation clerk', 'logistics', 'port', 'desk', { u: 'civic' }),
  J('coldStoreTech', 'Cold-store technician', 'logistics', 'coldStore', 'stock', { u: 'medWhite', shifts: [[4.5, 12.5], [12, 20]], days: 'all', per: 2 }),
  J('ferryCaptain', 'Ferry captain', 'logistics', 'port', 'drive', { u: 'ferry', shifts: [[6, 14], [13.5, 21.5]], days: 'all', vehicle: 'ferry', wage: 4 }),
  J('deckhand', 'Ferry deckhand', 'logistics', 'port', 'drive', { u: 'ferry', shifts: [[6, 14], [13.5, 21.5]], days: 'all', per: 2, vehicle: 'ferry' }),
  J('fishMonger', 'Fish-market trader', 'logistics', 'port', 'counter', { u: 'market', shifts: [[4.5, 12]], days: 'six', per: 2 }),

  // ---------------------------------------------------------------- 4B supermarket / retail
  J('supermarketManager', 'Supermarket manager', 'retail', 'supermarket', 'desk', { u: 'market', shifts: [[8, 18]], days: 'all', wage: 3 }),
  J('retailSupervisor', 'Retail supervisor', 'retail', 'supermarket', 'counter', { u: 'market', shifts: RETAIL, days: 'all', visible: false }),
  J('cashier', 'Cashier', 'retail', 'supermarket', 'counter', { u: 'market', shifts: RETAIL, days: 'all', per: 3, minAge: 16, visible: false }),
  J('shelfStocker', 'Shelf-stocker', 'retail', 'supermarket', 'stock', { u: 'market', shifts: [[5, 13], [20, 4]], days: 'all', per: 2, minAge: 16 }),
  J('produceAssistant', 'Produce assistant', 'retail', 'supermarket', 'stock', { u: 'market', shifts: [[6, 14]], days: 'all' }),
  J('butcher', 'Butcher / meat counter worker', 'retail', 'supermarket', 'counter', { u: 'chef', shifts: RETAIL, days: 'six', visible: false }),
  J('stockroomClerk', 'Stockroom clerk', 'retail', 'supermarket', 'stock', { u: 'market', shifts: [[6, 14.5]], days: 'six' }),
  J('receivingClerk', 'Delivery receiving clerk', 'retail', 'supermarket', 'dock', { u: 'market', shifts: [[5.5, 13.5]], days: 'six' }),
  J('securityAttendant', 'Security attendant', 'retail', 'supermarket', 'guard', { u: 'security', shifts: RETAIL, days: 'all' }),

  // ---------------------------------------------------------------- 4B hotel / hospitality / tourism
  J('hotelManager', 'Hotel manager', 'hospitality', 'hotel', 'desk', { u: 'hotel', shifts: [[8, 18]], days: 'all', wage: 4 }),
  J('hotelReceptionist', 'Hotel receptionist', 'hospitality', 'hotel', 'counter', { u: 'hotel', shifts: ROTA3, days: 'rota', per: 3, visible: false }),
  J('concierge', 'Concierge', 'hospitality', 'hotel', 'guard', { u: 'hotel', shifts: [[7, 15], [15, 23]], days: 'all' }),
  J('housekeeper', 'Housekeeping attendant', 'hospitality', 'hotel', 'clean', { u: 'housekeeping', shifts: [[8, 16]], days: 'all', per: 3 }),
  J('laundryWorker', 'Laundry worker', 'hospitality', 'hotel', 'stock', { u: 'housekeeping', shifts: [[7, 15]], days: 'all' }),
  J('hotelMaintenance', 'Hotel maintenance technician', 'hospitality', 'hotel', 'maintain', { u: 'utility', shifts: DAY, days: 'six' }),
  J('chef', 'Chef', 'hospitality', 'hotel', 'stock', { u: 'chef', shifts: [[6, 14.5], [14, 22.5]], days: 'all', wage: 3 }),
  J('kitchenAssistant', 'Kitchen assistant', 'hospitality', 'hotel', 'stock', { u: 'chef', shifts: [[6, 14.5], [14, 22.5]], days: 'all', minAge: 16 }),
  J('waiter', 'Waiter / server', 'hospitality', 'hotel', 'serve', { u: 'waiter', shifts: [[7, 15], [16, 23]], days: 'all', per: 2, minAge: 16 }),
  J('tourGuide', 'Tour guide', 'hospitality', 'hotel', 'patrol', { u: 'beach', shifts: [[9, 17]], days: 'all' }),
  J('visitorInfo', 'Visitor-information assistant', 'hospitality', 'station', 'counter', { u: 'beach', shifts: [[8.5, 18]], days: 'all' }),
  J('kioskVendor', 'Beach café / kiosk attendant', 'hospitality', 'beachKiosk', 'kiosk', { u: 'beach', shifts: [[8.5, 19]], days: 'all', per: 2, minAge: 16 }),
  J('waterSportsInstructor', 'Water-sports instructor', 'hospitality', 'lifeguardTower', 'coach', { u: 'lifeguard', shifts: [[9.5, 17.5]], days: 'all', max: 3 }),
  J('beachCleaner', 'Beach cleaner', 'hospitality', 'lifeguardTower', 'clean', { u: 'sanitation', shifts: [[6, 12]], days: 'all', max: 3 }),
  J('lifeguard', 'Lifeguard', 'hospitality', 'lifeguardTower', 'lifeguard', { u: 'lifeguard', shifts: [[8.5, 18.5]], days: 'all', per: 2, respond: 'medical' }),

  // ---------------------------------------------------------------- 4B transit / rail / tram
  J('trainDriver', 'Train driver', 'transit', 'railDepot', 'drive', { u: 'rail', shifts: TRANSIT, days: 'rota', per: 2, vehicle: 'train', wage: 3 }),
  J('conductor', 'Train conductor / onboard attendant', 'transit', 'railDepot', 'drive', { u: 'rail', shifts: TRANSIT, days: 'rota', per: 2, vehicle: 'train' }),
  J('tramDriver', 'Tram driver', 'transit', 'tramDepot', 'drive', { u: 'tram', shifts: TRANSIT, days: 'rota', per: 2, vehicle: 'tram' }),
  J('tramMechanic', 'Tram depot mechanic', 'transit', 'tramDepot', 'stock', { u: 'utility', shifts: [[7, 15.5], [22, 6]], days: 'rota' }),
  J('trackWorker', 'Rail-track maintenance worker', 'transit', 'railDepot', 'maintain', { u: 'railWork', shifts: [[7, 15.5], [22, 6]], days: 'rota', per: 2 }),
  J('overheadTech', 'Overhead-line technician', 'transit', 'tramDepot', 'maintain', { u: 'railWork', shifts: [[22, 6], [7, 15.5]], days: 'rota' }),
  J('signalTech', 'Signal technician', 'transit', 'railDepot', 'maintain', { u: 'railWork', shifts: DAY, days: 'rota' }),
  J('networkController', 'Network controller / dispatcher', 'transit', 'railDepot', 'desk', { u: 'rail', shifts: ROTA3, days: 'rota', per: 3 }),
  J('stationManager', 'Station manager', 'transit', 'station', 'desk', { u: 'station', shifts: [[7, 17]], days: 'six', max: 1, wage: 3 }),
  J('stationStaff', 'Station customer-service / ticketing staff', 'transit', 'station', 'counter', { u: 'station', shifts: [[5.5, 14], [13.5, 22.5]], days: 'all', per: 3 }),
  J('busDriver', 'Bus driver', 'transit', 'busDepot', 'drive', { u: 'tram', shifts: TRANSIT, days: 'rota', per: 2, vehicle: 'bus' }),
  J('busMechanic', 'Bus depot mechanic', 'transit', 'busDepot', 'stock', { u: 'utility', shifts: DAY, days: 'rota' }),

  // ---------------------------------------------------------------- 4C industrial (the eight working factories)
  J('factoryManager', 'Factory manager', 'industry', 'factory', 'desk', { u: 'factoryLead', wage: 4 }),
  J('shiftSupervisor', 'Shift supervisor', 'industry', 'factory', 'dock', { u: 'factoryLead', shifts: [[6, 14], [14, 22]], days: 'six', max: 8 }),
  J('lineSupervisor', 'Production-line supervisor', 'industry', 'factory', 'dock', { u: 'factoryLead', shifts: DAY, days: 'six', max: 6 }),
  J('productionEngineer', 'Production engineer', 'industry', 'factory', 'dock', { u: 'factory', shifts: DAY, max: 8, wage: 3 }),
  J('machineOperator', 'Machine / process operator', 'industry', 'factory', 'dock', { u: 'factory', shifts: [[6, 14], [14, 22], [22, 6]], days: 'rota', per: 3 }),
  J('assemblyWorker', 'Assembly worker', 'industry', 'factory', 'dock', { u: 'factory', shifts: [[6, 14], [14, 22]], days: 'six', per: 2 }),
  J('cncMachinist', 'CNC machinist', 'industry', 'factory', 'dock', { u: 'factory', shifts: DAY, days: 'six', max: 4 }),
  J('welder', 'Welder / fabricator', 'industry', 'factory', 'dock', { u: 'welder', shifts: DAY, days: 'six', max: 4 }),
  J('qcInspector', 'Quality-control inspector', 'industry', 'factory', 'dock', { u: 'qc', shifts: DAY, max: 4 }),
  J('qaSpecialist', 'Quality-assurance specialist', 'industry', 'factory', 'desk', { u: 'qc', max: 3 }),
  J('industrialElectrician', 'Industrial electrician', 'industry', 'factory', 'maintain', { u: 'utility', shifts: DAY, max: 3 }),
  J('millwright', 'Industrial mechanic / millwright', 'industry', 'factory', 'maintain', { u: 'utility', shifts: DAY, max: 3 }),
  J('roboticsTech', 'Robotics / automation technician', 'industry', 'factory', 'dock', { u: 'factory', shifts: DAY, max: 4 }),
  J('instrumentTech', 'Instrumentation technician', 'industry', 'factory', 'dock', { u: 'factory', shifts: DAY, max: 3 }),
  J('packagingWorker', 'Packaging worker', 'industry', 'factory', 'stock', { u: 'warehouse', shifts: [[6, 14], [14, 22]], days: 'six', max: 6 }),
  J('industrialCleaner', 'Industrial cleaner', 'industry', 'factory', 'clean', { u: 'housekeeping', shifts: [[18, 2]], days: 'six', max: 4 }),
  J('safetyOfficer', 'Health-and-safety officer', 'industry', 'factory', 'patrol', { u: 'hiVis', max: 2 }),
  // construction & city maintenance (based at the municipal works yard, working out on the streets)
  J('architect', 'Architect', 'industry', 'project', 'desk', { u: 'architect', max: 4, wage: 4 }),
  J('civilEngineer', 'Civil / structural engineer', 'industry', 'municipalWorks', 'maintain', { u: 'hiVis', wage: 4 }),
  J('constructionPM', 'Construction project manager', 'industry', 'municipalWorks', 'desk', { u: 'hiVis', wage: 4 }),
  J('foreperson', 'Site foreperson', 'industry', 'municipalWorks', 'maintain', { u: 'build', shifts: [[7, 16]], days: 'six' }),
  J('constructionWorker', 'General construction worker', 'industry', 'municipalWorks', 'maintain', { u: 'build', shifts: [[7, 16]], days: 'six', per: 3 }),
  J('carpenter', 'Carpenter', 'industry', 'municipalWorks', 'maintain', { u: 'build', shifts: [[7, 16]], days: 'six' }),
  J('mason', 'Mason / bricklayer', 'industry', 'municipalWorks', 'maintain', { u: 'build', shifts: [[7, 16]], days: 'six' }),
  J('painter', 'Painter', 'industry', 'municipalWorks', 'maintain', { u: 'painter', shifts: [[8, 17]] }),
  J('glazier', 'Glazier', 'industry', 'municipalWorks', 'maintain', { u: 'build', shifts: [[8, 17]] }),
  J('buildingTech', 'Building maintenance technician', 'industry', 'cityHall', 'maintain', { u: 'utility', shifts: DAY }),
  J('roadWorker', 'Road maintenance worker', 'industry', 'municipalWorks', 'maintain', { u: 'hiVisOrange', shifts: [[7, 15.5], [21, 5]], days: 'six', per: 2 }),

  // ---------------------------------------------------------------- 4D culture / neighbourhood
  J('librarian', 'Public librarian', 'culture', 'library', 'counter', { u: 'library', shifts: [[9, 17.5], [12, 20]], days: 'six', per: 2, visible: false }),
  J('archivist', 'Archivist', 'culture', 'centre', 'desk', { u: 'library', max: 1 }),
  J('museumAttendant', 'Museum / gallery attendant', 'culture', 'museum', 'guard', { u: 'museum', shifts: [[9, 17.5]], days: 'all', per: 2 }),
  J('curator', 'Museum curator / educator', 'culture', 'museum', 'desk', { u: 'museum', wage: 3 }),
  J('gymAttendant', 'Gym / recreation-centre attendant', 'culture', 'gym', 'counter', { u: 'gym', shifts: [[6, 14], [14, 22]], days: 'all', visible: false }),
  J('fitnessInstructor', 'Fitness instructor', 'culture', 'gym', 'coach', { u: 'gym', shifts: [[7, 13], [15, 21]], days: 'all' }),
  J('groundskeeper', 'Sports-ground groundskeeper', 'culture', 'sportsGround', 'garden', { u: 'ground', shifts: [[6.5, 15]], days: 'six' }),
  J('eventCoordinator', 'Event coordinator', 'culture', 'eventHall', 'desk', { u: 'event', shifts: [[10, 19]], days: 'events' }),
  J('eventCrew', 'Event setup crew', 'culture', 'eventHall', 'stock', { u: 'event', shifts: [[14, 23]], days: 'events', per: 2 }),
  J('musician', 'Musician / performer', 'culture', 'square', 'perform', { shifts: [[16, 21]], days: 'events', max: 2 }),
  J('journalist', 'Journalist / photographer', 'culture', 'project', 'patrol', { max: 2 }),
  J('socialWorker', 'Social / community worker', 'culture', 'centre', 'patrol', { u: 'civic', max: 2 }),
  J('shrineCaretaker', 'Religious / shrine caretaker', 'culture', 'shrine', 'garden', { u: 'shrine', shifts: [[6, 15]], days: 'all', max: 2 }),
  J('petCare', 'Pet-care worker', 'culture', 'park', 'patrol', { u: 'ground', shifts: [[7.5, 12], [15, 19]], days: 'all', max: 2 }),

  // ---------------------------------------------------------------- the town's existing roles
  J('factory', 'Factory engineer', 'town', 'project', 'desk', { u: null, shifts: [[8, 17]], per: 1, max: 70, model: 'character-worker', visible: true, wage: 3 }),
  J('shop', 'Shopkeeper', 'town', 'shop', 'counter', { u: 'shop', shifts: [[9.5, 19]], days: 'six', per: 3 }),
  J('cook', 'Cook', 'town', 'food', 'counter', { u: 'cook', shifts: [[10.5, 21]], days: 'all', per: 3 }),
  J('barista', 'Café staff', 'town', 'cafe', 'counter', { u: 'cafe', shifts: [[7, 16]], days: 'all', per: 3, minAge: 16 }),
  J('centre', 'Community centre staff', 'town', 'centre', 'desk', { u: 'civic', shifts: [[9, 17]], per: 4 }),
  J('gardener', 'Gardener', 'town', 'garden', 'garden', { u: 'gardener', shifts: [[7, 14]], days: 'six', max: 4 }),
  J('commuter', 'Office worker (works out of town)', 'town', 'commute', 'commute', { shifts: [[7.5, 18]], max: Infinity, visible: false }),
];

export const OCC = new Map(OCCUPATIONS.map((o) => [o.id, o]));
/** Workplace kinds that are facilities from the infrastructure registry (vs existing POI kinds). */
export const FACILITY_KINDS = ['hospital', 'clinic', 'pharmacy', 'fireStation', 'policeStation', 'policeBox', 'school', 'nursery', 'university',
  'cityHall', 'municipalWorks', 'substation', 'powerPlant', 'waterPlant', 'wastewaterPlant', 'wasteDepot', 'warehouse', 'coldStore', 'port',
  'supermarket', 'hotel', 'tramDepot', 'railDepot', 'library', 'museum', 'gym', 'sportsGround', 'eventHall', 'busDepot'];
/** Alias facility kinds (a sportsHall counts as a gym). */
export const KIND_ALIAS = { gym: ['gym', 'sportsHall'] };
