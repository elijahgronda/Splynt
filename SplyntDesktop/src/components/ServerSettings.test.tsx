import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountServers } from "./ServerSettings";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const primary = "https://music.example.test";
const backup = "http://192.168.1.10:4533";
const profile = {
  id: "server", name: "Music", displayHost: "music.example.test", username: "listener",
  allowsSelfSigned: false, isActive: true,
};

async function openDetails(addresses: string[], offline = false, addressAnswers = false) {
  const actions = {
    switchToProfile: vi.fn(), switchToRequest: vi.fn(), removeProfile: vi.fn(),
    signOut: vi.fn(), refreshLibrary: vi.fn(),
  };
  let details = { ...profile, server: primary, headers: [], addresses, activeAddress: primary };
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args) => {
    if (command === "list_profiles") return [profile];
    if (command === "profile_details") return details;
    if (command === "set_profile_addresses") {
      details = { ...details, addresses: args.addresses };
      return details;
    }
    if (command === "use_profile_address") {
      if (!addressAnswers) throw "That address didn’t answer.";
      details = { ...details, activeAddress: args.address };
      return details;
    }
  });
  render(<AccountServers actions={actions} library={{ server: profile, albums: [] }} offline={offline} offlineMode={offline} />);
  fireEvent.click(await screen.findByRole("button", { name: "Details for Music" }));
  return { actions, dialog: within(await screen.findByRole("dialog")) };
}

describe("server addresses", () => {
  it("adds, edits and reorders addresses without switching profiles", async () => {
    const { actions, dialog } = await openDetails([primary]);
    const input = await dialog.findByRole("textbox", { name: "New address" });
    expect(dialog.getByRole("button", { name: `Remove ${primary}` })).toBeDisabled();
    fireEvent.change(input, { target: { value: backup } });
    fireEvent.click(dialog.getByRole("button", { name: "Add address" }));
    fireEvent.click(await dialog.findByRole("button", { name: `Move ${backup} up` }));
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("set_profile_addresses", { profileId: "server", addresses: [backup, primary] }));
    fireEvent.click(await dialog.findByRole("button", { name: `Edit ${backup}` }));
    const edit = dialog.getByRole("textbox", { name: "Edit address" });
    fireEvent.change(edit, { target: { value: "https://backup.example.test" } });
    fireEvent.keyDown(edit, { key: "Enter" });
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("set_profile_addresses", { profileId: "server", addresses: ["https://backup.example.test", primary] }));
    expect(actions.switchToProfile).not.toHaveBeenCalled();
    expect(actions.signOut).not.toHaveBeenCalled();
  });

  it("shows a failed address selection and keeps the current connection", async () => {
    const { dialog } = await openDetails([primary, backup]);
    fireEvent.click(await dialog.findByRole("button", { name: `Use ${backup}` }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("That address didn’t answer.");
    expect(dialog.getByText("In use")).toBeInTheDocument();
  });

  it("uses a different address without switching profiles", async () => {
    const { actions, dialog } = await openDetails([primary, backup], false, true);
    fireEvent.click(await dialog.findByRole("button", { name: `Use ${backup}` }));
    await waitFor(() => expect(dialog.getByRole("button", { name: `Use ${primary}` })).toBeEnabled());
    expect(dialog.getByRole("button", { name: `Use ${backup}` })).toBeDisabled();
    expect(actions.switchToProfile).not.toHaveBeenCalled();
  });

  it("handles empty legacy lists and allows offline editing", async () => {
    const { dialog } = await openDetails([], true);
    expect(await dialog.findByRole("button", { name: `Remove ${primary}` })).toBeDisabled();
    expect(dialog.getByRole("button", { name: `Use ${primary}` })).toBeDisabled();
    expect(dialog.getByRole("button", { name: `Edit ${primary}` })).toBeEnabled();
  });

  it("exposes the end of a long list and its priority controls", async () => {
    const addresses = Array.from({ length: 160 }, (_, index) => `https://music-${index}.example.test`);
    const { dialog } = await openDetails(addresses, true);
    const list = await dialog.findByRole("list");
    expect(list.children).toHaveLength(160);
    const last = within(list.lastElementChild as HTMLElement);
    expect(last.getByRole("button", { name: `Move ${addresses[159]} down` })).toBeDisabled();
    expect(last.getByRole("button", { name: `Move ${addresses[159]} up` })).toBeEnabled();
  });
});
