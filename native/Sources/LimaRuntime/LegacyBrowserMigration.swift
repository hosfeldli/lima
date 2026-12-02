import LimaProtocol

/// Settings, credentials and file paths from the old organization model are
/// intentionally absent from the browser migration payload.
private struct ImportedWorkspace: Encodable {
    let id: String
    let name: String
    let parentID: String?
    let tabs: [LegacyWorkspace.Tab]
    let tabFolderStyles: [LegacyWorkspace.TabFolderStyle]?
    let bookmarks: [LegacyWorkspace.Bookmark]
    let pages: [PageLink]

    struct PageLink: Encodable {
        let reference: String
        let title: String?
    }
}

extension Runtime {
    func registerLegacyBrowserMigration() {
        register("migration.workspaceFolders") { [unowned self] _, context in
            guard context.origin == .browser else {
                throw BridgeError(.notAuthorized, "Only the browser can import the old sidebar.")
            }
            let pages = await LegacyWorkspaces.pages(store: self.store)
            let imported = try await LegacyWorkspaces.list(store: self.store).map { workspace in
                ImportedWorkspace(id: workspace.id, name: workspace.name, parentID: workspace.parentID,
                                  tabs: workspace.tabs, tabFolderStyles: workspace.tabFolderStyles,
                                  bookmarks: workspace.bookmarks,
                                  pages: pages.filter { $0.workspaceID == workspace.id }.map { .init(reference: $0.reference, title: $0.title) })
            }
            return try JSONValue.from(imported)
        }
    }
}
