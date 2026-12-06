import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountServers, type ServerActions } from "./ServerSettings";
import type { ConnectedLibrary, SubsonicScanStatus } from "../types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("Server scan trigger and status", () => {
  const library: ConnectedLibrary = {
    server: {
      displayHost: "music.example.test",
      username: "elijah",
      serverType: "navidrome",
      serverVersion: "0.52.5",
      apiVersion: "1.16.1",
    },
    albums: [],
  };

  const defaultActions: ServerActions = {
    switchToProfile: vi.fn(),
    switchToRequest: vi.fn(),
    removeProfile: vi.fn(),
    signOut: vi.fn(),
    refreshLibrary: vi.fn(),
  };

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "list_profiles") {
        return Promise.resolve([
          { id: "p1", displayHost: "music.example.test", username: "elijah", isActive: true },
        ]);
      }
      if (command === "get_scan_status") {
        return Promise.resolve({ scanning: false, count: 12345 } satisfies SubsonicScanStatus);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads and displays server scan status on mount", async () => {
    render(<AccountServers actions={defaultActions} library={library} offline={false} />);

    expect(await screen.findByText("Library scan")).toBeInTheDocument();
    expect(screen.getByText(/Idle · 12,345 items/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scan" })).toBeEnabled();
  });

  it("triggers start_scan and polls get_scan_status every 2 seconds until finished", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let scanRunning = false;
    let itemCount = 12345;

    invoke.mockImplementation((command: string) => {
      if (command === "list_profiles") {
        return Promise.resolve([
          { id: "p1", displayHost: "music.example.test", username: "elijah", isActive: true },
        ]);
      }
      if (command === "start_scan") {
        scanRunning = true;
        return Promise.resolve({ scanning: true, count: itemCount } satisfies SubsonicScanStatus);
      }
      if (command === "get_scan_status") {
        return Promise.resolve({ scanning: scanRunning, count: itemCount } satisfies SubsonicScanStatus);
      }
      return Promise.resolve(undefined);
    });

    render(<AccountServers actions={defaultActions} library={library} offline={false} />);

    // Wait for initial get_scan_status to resolve
    await act(async () => {
      await Promise.resolve();
    });

    const startBtn = screen.getByRole("button", { name: "Start scan" });
    await act(async () => {
      fireEvent.click(startBtn);
      await Promise.resolve();
    });

    expect(invoke).toHaveBeenCalledWith("start_scan");

    // While scanning: status is Scanning and button is disabled
    expect(screen.getByText(/Scanning · 12,345 items/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scan" })).toBeDisabled();

    // Advance 2 seconds - poll tick 1
    itemCount = 12380;
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    expect(invoke).toHaveBeenCalledWith("get_scan_status");
    expect(screen.getByText(/Scanning · 12,380 items/)).toBeInTheDocument();

    // Advance another 2 seconds - scan finishes
    scanRunning = false;
    itemCount = 12400;
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    // Scan completed
    expect(screen.getByText(/Idle · 12,400 items/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scan" })).toBeEnabled();
    expect(defaultActions.refreshLibrary).toHaveBeenCalled();
  });

  it("shows error note when the server refuses start_scan", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "list_profiles") {
        return Promise.resolve([
          { id: "p1", displayHost: "music.example.test", username: "elijah", isActive: true },
        ]);
      }
      if (command === "get_scan_status") {
        return Promise.resolve({ scanning: false, count: 500 } satisfies SubsonicScanStatus);
      }
      if (command === "start_scan") {
        return Promise.reject("The server rejected this request.");
      }
      return Promise.resolve(undefined);
    });

    render(<AccountServers actions={defaultActions} library={library} offline={false} />);

    const startBtn = await screen.findByRole("button", { name: "Start scan" });
    fireEvent.click(startBtn);

    expect(await screen.findByText(/The server didn't accept a scan request/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scan" })).toBeEnabled();
  });

  it("disables Start scan and does not poll while offline", async () => {
    render(<AccountServers actions={defaultActions} library={library} offline={true} />);

    const startBtn = await screen.findByRole("button", { name: "Start scan" });
    expect(startBtn).toBeDisabled();
    expect(invoke).not.toHaveBeenCalledWith("get_scan_status");
  });

  it("handles missing count gracefully", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "list_profiles") {
        return Promise.resolve([]);
      }
      if (command === "get_scan_status") {
        return Promise.resolve({ scanning: false } satisfies SubsonicScanStatus);
      }
      return Promise.resolve(undefined);
    });

    render(<AccountServers actions={defaultActions} library={library} offline={false} />);

    expect(await screen.findByText("Library scan")).toBeInTheDocument();
    expect(screen.getByText(/Idle\./)).toBeInTheDocument();
  });

  it("starts polling on mount if initial status is scanning: true", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let scanRunning = true;
    invoke.mockImplementation((command: string) => {
      if (command === "list_profiles") {
        return Promise.resolve([]);
      }
      if (command === "get_scan_status") {
        return Promise.resolve({ scanning: scanRunning, count: 50000 } satisfies SubsonicScanStatus);
      }
      return Promise.resolve(undefined);
    });

    render(<AccountServers actions={defaultActions} library={library} offline={false} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText(/Scanning · 50,000 items/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scan" })).toBeDisabled();

    // Advance timer to finish scan
    scanRunning = false;
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    expect(screen.getByText(/Idle · 50,000 items/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scan" })).toBeEnabled();
    expect(defaultActions.refreshLibrary).toHaveBeenCalled();
  });

  it("cancels interval when unmounted during active scan", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    invoke.mockImplementation((command: string) => {
      if (command === "list_profiles") {
        return Promise.resolve([]);
      }
      if (command === "get_scan_status") {
        return Promise.resolve({ scanning: true, count: 100 } satisfies SubsonicScanStatus);
      }
      return Promise.resolve(undefined);
    });

    const { unmount } = render(<AccountServers actions={defaultActions} library={library} offline={false} />);

    await act(async () => {
      await Promise.resolve();
    });

    const callsBeforeUnmount = invoke.mock.calls.filter((call) => call[0] === "get_scan_status").length;
    unmount();

    await act(async () => {
      vi.advanceTimersByTime(10000);
      await Promise.resolve();
    });

    const callsAfterUnmount = invoke.mock.calls.filter((call) => call[0] === "get_scan_status").length;
    expect(callsAfterUnmount).toBe(callsBeforeUnmount);
  });
});
