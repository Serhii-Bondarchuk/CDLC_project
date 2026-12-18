import { describe, expect, it } from "vitest";
import { assertSafeDatabaseName, databaseNameOf } from "../helpers/db";

describe("test database guard", () => {
  it("extracts the database name from a URI", () => {
    expect(databaseNameOf("mongodb://127.0.0.1:27017/vetclinic_test?retryWrites=true")).toBe("vetclinic_test");
  });

  it.each(["vetclinic_dev", "vetclinic_test", "vetclinic_e2e"])("accepts %s", (name) => {
    expect(assertSafeDatabaseName(`mongodb://127.0.0.1:27017/${name}`)).toBe(name);
  });

  it.each(["vetclinic", "vetclinic_prod", "admin", "vetclinic_test_backup"])("refuses %s", (name) => {
    expect(() => assertSafeDatabaseName(`mongodb://127.0.0.1:27017/${name}`)).toThrow(/must end in/);
  });

  it("refuses a URI without a database name", () => {
    expect(() => assertSafeDatabaseName("mongodb://127.0.0.1:27017")).toThrow(/no database name/);
  });
});
