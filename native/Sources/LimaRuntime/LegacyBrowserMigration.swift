import LimaProtocol

/// Settings, credentials and file paths from the old organization model are
/// intentionally absent from the browser migration payload.
private struct ImportedWorkspace: Encodable {
    let id: String
    let name: String
    let parentID: String?
    let tabs: [Workspace.Tab]
    let tabFolderStyles: [Workspace.TabFolderStyle]?
    let bookmarks: [Workspace.Bookmark]
    let pages: [PageLink]

    struct PageLink: Encodable {
        let reference: String
        let title: String?
    }
}

extension Runtime {
    func registerLegacyBrowserMigration() {
        register("migration.workspaceFolders") { [unowned self] _, context in
            guard context.origin == .browser, context.workspaceID == nil else {
                throw BridgeError(.notAuthorized, "Only the browser can import the old sidebar.")
            }
            var imported: [ImportedWorkspace] = []
            for workspace in await self.workspaces.list() {
                let pages = await self.resources.list(workspace: workspace.id, kind: .page)
                imported.append(ImportedWorkspace(id: workspace.id, name: workspace.name, parentID: workspace.parentID,
                                                   tabs: workspace.tabs, tabFolderStyles: workspace.tabFolderStyles,
                                                   bookmarks: workspace.bookmarks,
                                                   pages: pages.map { .init(reference: $0.reference, title: $0.title) }))
            }
            return try JSONValue.from(imported)
        }
    }
}
