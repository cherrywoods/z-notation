// Correct solutions of the templates written differently from the references, the way
// students write them: functions to sets instead of relations, the inverse relation,
// ∀-style invariants, pointwise updates, outputs by application, other arithmetic.
// Used by goals.variants.test.ts (every goal achieved, with a proof where possible) and
// goals.soundness.test.ts (no proof of something false).

import type { SpecDoc } from '../../spec/model';
import { referenceSpecOf } from '../../spec/topics';

export interface SchemaPatch {
  decls?: string;
  preds?: string;
}
export interface Variant {
  topic: string;
  label: string;
  state?: SchemaPatch;
  init?: SchemaPatch;
  ops?: Record<string, SchemaPatch>;
}

const lines = (...ls: string[]) => ls.join('\n');

export const VARIANTS: Variant[] = [
  // ── medication ────────────────────────────────────────────────────────────
  {
    topic: 'medication',
    label: 'functions to sets of drugs',
    state: {
      decls: lines('patients : ℙ PATIENT', 'allergic : PATIENT ⇸ ℙ DRUG', 'prescribed : PATIENT ⇸ ℙ DRUG'),
      preds: lines('dom allergic = patients', 'dom prescribed = patients', '∀ p ∈ patients . allergic(p) ∩ prescribed(p) = ∅'),
    },
    ops: {
      ViewPrescriptions: { preds: lines('p? ∈ patients', 'drugs! = prescribed(p?)') },
      Prescribe: {
        decls: lines('ΔWard', 'p? : PATIENT', 'd? : DRUG'),
        preds: lines('p? ∈ patients', 'prescribed′ = (prescribed ∖ {p? ↦ prescribed(p?)}) ∪ {p? ↦ {d?} ∪ prescribed(p?)}', 'allergic′ = allergic'),
      },
    },
  },
  {
    topic: 'medication',
    label: 'pairs with ∀',
    state: {
      preds: lines('∀ p ∈ dom allergic . p ∈ patients', '∀ p ∈ dom prescribed . p ∈ patients', '∀ p ∈ PATIENT; d ∈ DRUG . (p ↦ d) ∈ prescribed ⇒ (p ↦ d) ∉ allergic'),
    },
    ops: {
      Prescribe: { preds: lines('p? ∈ patients', 'prescribed′ = prescribed ∪ {p? ↦ drug?}') },
    },
  },
  // ── bank ──────────────────────────────────────────────────────────────────
  {
    topic: 'bank-account',
    label: 'pointwise withdrawal',
    state: { preds: lines('dom balance = dom owner', 'dom overdraft = dom owner', '∀ a ∈ dom owner . balance(a) ≥ -overdraft(a)') },
    ops: {
      QueryBalance: { preds: lines('(a? ↦ p?) ∈ owner', '(a? ↦ b!) ∈ balance') },
      Withdraw: {
        preds: lines(
          '(a? ↦ p?) ∈ owner',
          'dom balance′ = dom balance',
          'balance′(a?) = balance(a?) - amount?',
          '∀ b ∈ dom balance | b ≠ a? . balance′(b) = balance(b)',
        ),
      },
    },
  },
  // ── air traffic control ───────────────────────────────────────────────────
  {
    topic: 'air-traffic-control',
    label: 'runway to aircraft (the inverse)',
    state: {
      decls: lines('approaching : ℙ AIRCRAFT', 'occupied : ℙ RUNWAY', 'landing : RUNWAY ⇸ AIRCRAFT'),
      preds: lines('ran landing ⊆ approaching', '∀ r₁, r₂ ∈ dom landing . landing(r₁) = landing(r₂) ⇒ r₁ = r₂', 'dom landing ∩ occupied = ∅'),
    },
    ops: {
      FindClearance: { preds: lines('a? ∈ ran landing', '(r! ↦ a?) ∈ landing') },
      ClearToLand: { preds: lines('a? ∈ approaching', 'a? ∉ ran landing', 'r? ∉ occupied', 'r? ∉ dom landing', 'landing′ = landing ∪ {r? ↦ a?}') },
    },
  },
  {
    topic: 'air-traffic-control',
    label: '∀ instead of ∩',
    state: { preds: lines('dom cleared ⊆ approaching', '∀ a₁, a₂ ∈ dom cleared . cleared(a₁) = cleared(a₂) ⇒ a₁ = a₂', '∀ a ∈ dom cleared . cleared(a) ∉ occupied') },
  },
  // ── railway ───────────────────────────────────────────────────────────────
  {
    topic: 'railway-interlocking',
    label: 'blocks compared one by one',
    state: {
      preds: lines(
        '∀ t₁, t₂ ∈ dom at . at(t₁) = at(t₂) ⇒ t₁ = t₂',
        '∀ s ∈ green; t ∈ dom at . protects(s) ≠ at(t)',
        '∀ s₁, s₂ ∈ green . protects(s₁) = protects(s₂) ⇒ s₁ = s₂',
      ),
    },
    ops: {
      ClearSignal: { preds: lines('∀ t ∈ dom at . at(t) ≠ protects(s?)', '∀ g ∈ green . protects(g) ≠ protects(s?)', 'green′ = green ∪ {s?}') },
    },
  },
  // ── blood transfusion ─────────────────────────────────────────────────────
  {
    topic: 'blood-transfusion',
    label: 'in stock as a set difference',
    state: {
      preds: lines('dom issued ⊆ dom unitType', 'ran issued ⊆ dom patientType', '∀ u ∈ dom issued; p ∈ PATIENT . issued(u) = p ⇒ (unitType(u) ↦ patientType(p)) ∈ compatible'),
    },
    ops: {
      CompatibleUnits: { preds: lines('p? ∈ dom patientType', 'units! = { u ∈ dom unitType ∖ dom issued | (unitType(u) ↦ patientType(p?)) ∈ compatible }') },
    },
  },
  // ── access control ────────────────────────────────────────────────────────
  {
    topic: 'access-control',
    label: 'functions to sets of roles',
    state: {
      decls: lines('users : ℙ USER', 'holds : USER ⇸ ℙ ROLE', 'grants : ROLE ↔ PERMISSION', 'conflicts : ROLE ↔ ROLE'),
      preds: lines(
        'dom holds = users',
        '∀ r ∈ ROLE . (r ↦ r) ∉ conflicts',
        '∀ r₁, r₂ ∈ ROLE . (r₁ ↦ r₂) ∈ conflicts ⇒ (r₂ ↦ r₁) ∈ conflicts',
        '∀ u ∈ dom holds; r₁, r₂ ∈ ROLE . r₁ ∈ holds(u) ∧ r₂ ∈ holds(u) ⇒ (r₁ ↦ r₂) ∉ conflicts',
      ),
    },
    ops: {
      ListPermissions: { preds: lines('user? ∈ users', 'perms! = { p ∈ PERMISSION | ∃ r ∈ holds(user?) . (r ↦ p) ∈ grants }') },
      AssignRole: {
        preds: lines(
          'user? ∈ users',
          '∀ r ∈ holds(user?) . (r ↦ role?) ∉ conflicts',
          'holds′ = (holds ∖ {user? ↦ holds(user?)}) ∪ {user? ↦ holds(user?) ∪ {role?}}',
        ),
      },
    },
  },
  // ── cloakroom ─────────────────────────────────────────────────────────────
  {
    topic: 'cloakroom',
    label: 'both variables updated',
    ops: {
      HandIn: { preds: lines('t? ∉ checkedIn', 'coat′ = coat ∪ {t? ↦ c?}', 'checkedIn′ = checkedIn ∪ {t?}') },
    },
  },
  // ── hotel ─────────────────────────────────────────────────────────────────
  {
    topic: 'hotel',
    label: 'room to guest (the inverse)',
    state: {
      decls: lines('guests : ℙ GUEST', 'guestIn : ROOM ⇸ GUEST'),
      preds: lines('guests = ran guestIn', '∀ r₁, r₂ ∈ dom guestIn . guestIn(r₁) = guestIn(r₂) ⇒ r₁ = r₂'),
    },
    ops: {
      WhichRoom: { preds: lines('g? ∈ guests', '(r! ↦ g?) ∈ guestIn') },
      CheckIn: { decls: lines('ΔHotel', 'g? : GUEST', 'r! : ROOM'), preds: lines('g? ∉ guests', 'r! ∉ dom guestIn', 'guestIn′ = guestIn ∪ {r! ↦ g?}') },
    },
  },
  {
    topic: 'hotel',
    label: 'distinct guests, distinct rooms',
    state: {
      decls: lines('guests : ℙ GUEST', 'rooms : GUEST ⇸ ROOM'),
      preds: lines('guests = dom rooms', '∀ g, h ∈ guests . g ≠ h ⇒ rooms(g) ≠ rooms(h)'),
    },
    ops: {
      WhichRoom: { preds: lines('g? ∈ guests', 'r! = rooms(g?)') },
      CheckIn: { decls: lines('ΔHotel', 'g? : GUEST', 'r! : ROOM'), preds: lines('g? ∉ guests', 'r! ∉ ran rooms', 'rooms′ = rooms ∪ {g? ↦ r!}') },
    },
  },
  // ── course enrolment ──────────────────────────────────────────────────────
  {
    topic: 'course-enrolment',
    label: 'places counted the other way round',
    state: { preds: lines('registered ⊆ matriculated', 'capacity ≥ #registered') },
    ops: {
      PlacesLeft: { preds: lines('free! + #registered = capacity') },
      Register: { preds: lines('s? ∈ matriculated ∖ registered', '#registered + 1 ≤ capacity', 'registered′ = registered ∪ {s?}') },
    },
  },
  // ── bike rental ───────────────────────────────────────────────────────────
  {
    topic: 'bike-rental',
    label: 'customer to bike as a relation',
    state: {
      decls: lines('bikes : ℙ BIKE', 'members : ℙ CUSTOMER', 'rentals : CUSTOMER ↔ BIKE'),
      preds: lines('dom rentals ⊆ members', 'ran rentals ⊆ bikes', '∀ c₁, c₂ ∈ dom rentals; b ∈ ran rentals . (c₁ ↦ b) ∈ rentals ∧ (c₂ ↦ b) ∈ rentals ⇒ c₁ = c₂'),
    },
    init: { preds: 'rentals = ∅' },
    ops: {
      WhoHas: { preds: lines('b? ∈ ran rentals', '(c! ↦ b?) ∈ rentals') },
      Rent: { preds: lines('b? ∈ bikes', 'b? ∉ ran rentals', 'c? ∈ members', 'rentals′ = rentals ∪ {c? ↦ b?}') },
    },
  },
];

export function variantSpec(v: Variant): SpecDoc {
  const s = structuredClone(referenceSpecOf(v.topic)!);
  Object.assign(s.state, v.state);
  if (s.init) Object.assign(s.init, v.init);
  for (const [name, p] of Object.entries(v.ops ?? {})) Object.assign(s.operations.find((o) => o.name === name)!, p);
  return s;
}
