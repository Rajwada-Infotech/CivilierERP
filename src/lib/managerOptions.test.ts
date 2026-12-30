import { expect, it } from "vitest";
import { managerOptions } from "./managerOptions";

const active = [{ id: 1, label: "Asha", code: "E1" }, { id: 2, label: "Bikash", code: null }, { id: 3, label: "Chandan", code: "E3" }];

it("offers every active employee for a new record", () => {
  expect(managerOptions(active).map((o) => o.label)).toEqual(["Asha (E1)", "Bikash", "Chandan (E3)"]);
});
it("leaves out the employee being edited", () => {
  expect(managerOptions(active, { _id: "2", reportingManagerId: "1" }).map((o) => o.value)).toEqual(["1", "3"]);
});
it("keeps a saved manager who is no longer active", () => {
  expect(managerOptions(active, { _id: "2", reportingManagerId: "9", reportingManagerName: "Old Manager" })[0]).toEqual({ value: "9", label: "Old Manager" });
});
