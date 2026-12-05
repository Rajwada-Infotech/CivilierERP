import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import Users from "@/pages/Users";

vi.mock("@/components/Breadcrumbs", () => ({
  Breadcrumbs: () => null,
}));

vi.mock("@/api/roleApi", () => ({
  getRolesList: vi.fn().mockResolvedValue([{ RId: 4, RName: "Accountant" }]),
}));

vi.mock("@/api/departmentMasterApi", () => ({
  getDepartmentOptions: vi.fn().mockResolvedValue([{ Id: 2, DepartmentName: "Accounts" }]),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

describe("Users page activation & deactivation end-to-end flow", () => {
  let serverUsers: any[];
  let putCalls: { url: string; body: any }[];

  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    putCalls = [];
    serverUsers = [
      {
        id: 2,
        name: "Sanjit Kumar Ray",
        email: "sanjitkumar@civiliererp.in",
        role: "accountant",
        roleName: "Accountant",
        RoleId: 4,
        DepartmentId: 2,
        DepartmentName: "Accounts",
        created_datetime: "2025-01-01T00:00:00Z",
        discontinue: false,
        StatusReason: "Re-activated today",
        StatusChangedAt: new Date().toISOString(),
        StatusChangedBy: "Super Admin",
        can_accept_tickets: false,
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/users" && (!init?.method || init.method === "GET")) {
          return new Response(JSON.stringify(serverUsers.map((u) => ({ ...u }))), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.startsWith("/api/users/") && init?.method === "PUT") {
          const body = JSON.parse(String(init.body || "{}"));
          putCalls.push({ url, body });
          const id = Number(url.split("/").pop());
          serverUsers = serverUsers.map((u) =>
            u.id === id
              ? {
                  ...u,
                  discontinue: body.discontinue ?? u.discontinue,
                  StatusReason: body.reason ?? u.StatusReason,
                  StatusChangedAt: new Date().toISOString(),
                }
              : u,
          );
          return new Response(JSON.stringify({ message: "User updated" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );
  });

  function renderPage() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Users />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("supports full round-trip: deactivate -> activate -> deactivate via table and edit drawer", async () => {
    renderPage();

    // Even with a fresh StatusChangedAt, Deactivate is enabled and no "Held" label is shown
    const [deactivateBtn] = await screen.findAllByRole("button", { name: "Deactivate" });
    expect(deactivateBtn).toBeEnabled();
    expect(screen.queryByText(/Held to/i)).not.toBeInTheDocument();

    // 1) Deactivate from table row
    fireEvent.click(deactivateBtn);
    expect(await screen.findByText("Deactivate user")).toBeInTheDocument();

    const reasonInput = screen.getByPlaceholderText("Reason (at least 5 characters)");
    const dialogDeactivateBtns = screen.getAllByRole("button", { name: "Deactivate" });
    const confirmDeactivate = dialogDeactivateBtns[dialogDeactivateBtns.length - 1];
    expect(confirmDeactivate).toBeDisabled();

    fireEvent.change(reasonInput, { target: { value: "Left company" } });
    expect(confirmDeactivate).toBeEnabled();
    fireEvent.click(confirmDeactivate);

    await waitFor(() => {
      expect(putCalls).toHaveLength(1);
    });
    expect(putCalls[0]).toEqual({
      url: "/api/users/2",
      body: { discontinue: true, reason: "Left company" },
    });

    // UI refreshes to Inactive + Activate button
    const [activateBtn] = await screen.findAllByRole("button", { name: "Activate" });
    expect(activateBtn).toBeEnabled();

    // 2) Activate from table row
    fireEvent.click(activateBtn);
    expect(await screen.findByText("Activate user")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Reason (at least 5 characters)"), {
      target: { value: "Rejoined team" },
    });
    const dialogActivateBtns = screen.getAllByRole("button", { name: "Activate" });
    fireEvent.click(dialogActivateBtns[dialogActivateBtns.length - 1]);

    await waitFor(() => {
      expect(putCalls).toHaveLength(2);
    });
    expect(putCalls[1]).toEqual({
      url: "/api/users/2",
      body: { discontinue: false, reason: "Rejoined team" },
    });

    // 3) Deactivate immediately again via Edit Drawer
    await screen.findAllByRole("button", { name: "Deactivate" });
    fireEvent.click(screen.getAllByTitle("Edit")[0]);
    const activeCheckbox = await screen.findByLabelText("Active User");
    expect(activeCheckbox).toBeChecked();
    fireEvent.click(activeCheckbox);
    fireEvent.click(screen.getByRole("button", { name: "Update user" }));

    expect(await screen.findByText("Deactivate user")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Reason (at least 5 characters)"), {
      target: { value: "Second deactivation" },
    });
    const dialogButtons = screen.getAllByRole("button", { name: "Deactivate" });
    fireEvent.click(dialogButtons[dialogButtons.length - 1]);

    await waitFor(() => {
      expect(putCalls).toHaveLength(3);
    });
    expect(putCalls[2].url).toBe("/api/users/2");
    expect(putCalls[2].body.discontinue).toBe(true);
    expect(putCalls[2].body.reason).toBe("Second deactivation");
  });
});
