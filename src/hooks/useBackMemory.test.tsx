import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { expect, it } from "vitest";
import { useBackMemory, useBackState, useOnChange, useSaveBackMemory } from "./useBackMemory";

function List() {
  const nav = useNavigate();
  const saved = useBackMemory<{ period: string }>("list");
  const [period, setPeriod] = useState(saved?.period ?? "month");
  useSaveBackMemory("list", { period });
  return <><p data-testid="p">{period}</p><button onClick={() => setPeriod("today")}>Today</button><button onClick={() => nav("/day")}>Open day</button></>;
}
function Day() {
  const nav = useNavigate();
  return <><button onClick={() => nav(-1)}>Back</button><button onClick={() => nav("/list")}>Menu</button></>;
}

it("Back returns to the period that was chosen; opening from the menu starts from the default", () => {
  render(<MemoryRouter initialEntries={["/list"]}><Routes><Route path="/list" element={<List />} /><Route path="/day" element={<Day />} /></Routes></MemoryRouter>);
  fireEvent.click(screen.getByText("Today"));
  fireEvent.click(screen.getByText("Open day"));
  fireEvent.click(screen.getByText("Back"));
  expect(screen.getByTestId("p").textContent).toBe("today");
  fireEvent.click(screen.getByText("Open day"));
  fireEvent.click(screen.getByText("Menu"));
  expect(screen.getByTestId("p").textContent).toBe("month");
});

function Paged() {
  const nav = useNavigate();
  const [group, setGroup] = useBackState("group", "Needs action");
  const [page, setPage] = useBackState("page", 1);
  useOnChange(group, () => setPage(1));
  return <><p data-testid="p">{group} {page}</p><button onClick={() => setGroup("All")}>All</button><button onClick={() => setPage(3)}>Page 3</button><button onClick={() => nav("/day")}>Open day</button></>;
}
it("a list comes back on its group and page, and a new group starts at page 1", () => {
  render(<MemoryRouter initialEntries={["/list"]}><Routes><Route path="/list" element={<Paged />} /><Route path="/day" element={<Day />} /></Routes></MemoryRouter>);
  fireEvent.click(screen.getByText("Page 3"));
  fireEvent.click(screen.getByText("All"));
  expect(screen.getByTestId("p").textContent).toBe("All 1");
  fireEvent.click(screen.getByText("Page 3"));
  fireEvent.click(screen.getByText("Open day"));
  fireEvent.click(screen.getByText("Back"));
  expect(screen.getByTestId("p").textContent).toBe("All 3");
});
