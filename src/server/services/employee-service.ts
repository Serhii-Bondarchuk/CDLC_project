import type { QueryFilter } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan, scopeFilter } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { NotFoundError, ValidationError } from "@/server/http/errors";
import { Employee, type EmployeeAttrs } from "@/server/models/employee";
import { paginated, type Paginated } from "@/shared/pagination";
import { ROLES, type EmployeeRole, type Specialization } from "@/shared/roles";
import {
  SPECIALIZATION_ONLY_FOR_VETERINARIANS,
  type CreateEmployeeInput,
  type ListEmployeesQuery,
  type UpdateEmployeeInput,
} from "@/shared/schemas/employee";

/** The employee as the API returns it: an allow-list, never the stored document. */
export interface EmployeeView {
  id: string;
  fullName: string;
  role: EmployeeRole;
  specialization?: Specialization;
  /** Minor units. */
  rate: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

type EmployeeRecord = EmployeeAttrs & { _id: unknown; createdAt?: Date; updatedAt?: Date };

function toView(employee: EmployeeRecord): EmployeeView {
  const view: EmployeeView = {
    id: String(employee._id),
    fullName: employee.fullName,
    role: employee.role as EmployeeRole,
    rate: employee.rate,
    active: employee.active,
    createdAt: (employee.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (employee.updatedAt ?? new Date(0)).toISOString(),
  };
  if (employee.specialization) view.specialization = employee.specialization as Specialization;
  return view;
}

/** `{ _id: id }` and the actor's scope both constrain `_id`, so they are combined with `$and`. */
function scopedById(actor: Actor, id: string): QueryFilter<EmployeeAttrs> {
  return { $and: [{ _id: id }, scopeFilter(actor, "employee")] };
}

async function loadScoped(actor: Actor, id: string) {
  const employee = await Employee.findOne(scopedById(actor, id));
  if (!employee) throw new NotFoundError();
  return employee;
}

export async function list(actor: Actor, query: ListEmployeesQuery): Promise<Paginated<EmployeeView>> {
  assertRoleCan(actor, "employee:read");
  await connectDb();

  const filter: QueryFilter<EmployeeAttrs> = { $and: [scopeFilter(actor, "employee")] };
  if (query.role !== undefined) filter.role = query.role;
  if (query.active !== undefined) filter.active = query.active;

  const [items, total] = await Promise.all([
    Employee.find(filter)
      .sort({ fullName: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Employee.countDocuments(filter),
  ]);
  return paginated(items.map(toView), total, query);
}

export async function get(actor: Actor, id: string): Promise<EmployeeView> {
  assertRoleCan(actor, "employee:read");
  await connectDb();
  const employee = await Employee.findOne(scopedById(actor, id)).lean();
  if (!employee) throw new NotFoundError();
  return toView(employee);
}

export async function create(actor: Actor, input: CreateEmployeeInput): Promise<EmployeeView> {
  assertRoleCan(actor, "employee:create");
  await connectDb();
  const employee = await Employee.create(input);
  return toView(employee.toObject());
}

export async function update(actor: Actor, id: string, input: UpdateEmployeeInput): Promise<EmployeeView> {
  assertRoleCan(actor, "employee:update");
  await connectDb();
  const employee = await loadScoped(actor, id);

  if (input.specialization != null && employee.role !== ROLES.VETERINARIAN) {
    throw new ValidationError({ specialization: [SPECIALIZATION_ONLY_FOR_VETERINARIANS] });
  }

  if (input.fullName !== undefined) employee.fullName = input.fullName;
  if (input.rate !== undefined) employee.rate = input.rate;
  if (input.active !== undefined) employee.active = input.active;
  if (input.specialization !== undefined) {
    employee.specialization = input.specialization ?? undefined;
  }
  await employee.save();
  return toView(employee.toObject());
}

/** "Delete" of an employee is deactivation: the record and every reference to it stay (BE-1, § 2). */
export async function deactivate(actor: Actor, id: string): Promise<EmployeeView> {
  assertRoleCan(actor, "employee:delete");
  await connectDb();
  const employee = await Employee.findOneAndUpdate(
    scopedById(actor, id),
    { $set: { active: false } },
    { returnDocument: "after" },
  ).lean();
  if (!employee) throw new NotFoundError();
  return toView(employee);
}

export const employeeService = { list, get, create, update, deactivate };
