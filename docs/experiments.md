# Following an experiment

An experiment is a saved view of job records. You can build one from existing work without adding a tracker or modifying a submission script.

## Choose the membership rule

Open **Jobs** and select **Save view**. Enter a name and choose a rule.

| Rule | Good for | When new jobs arrive |
| --- | --- | --- |
| Cluster and search | Revisiting a query such as `llm-sft` on Cluster A | Matching jobs join the view. Choosing all clusters is an explicit cross-cluster search. |
| Job name prefix | Following a recurring sweep under a single login | Only names starting with the prefix under that login match. Matching is case-sensitive. |
| Select individual jobs | Combining particular runs from more than one source | The selection stays fixed. Edit the view to add or remove members. |

Review the matching rows before saving. The preview includes last-known jobs and recent failures, so you can see whether a short prefix is too broad. A selected job that leaves the available records stays in the editor as **Not observed**. Its outcome is unknown.

The saved tab and sort apply when you open the view by name. You can still change tabs or narrow a saved view using the search field. **All jobs** leaves the saved view. **Edit view** lets you change its name or membership, remove it, or unpin it. Removing a view leaves the underlying jobs alone.

## Use the overview

**Pin to Overview** adds a row with running, queued and recent failure counts. Open a count to see its jobs. A lower bound such as **≥ 4** means four are known, with incomplete coverage. A dash means a reliable total is unavailable. Last-known jobs are counted separately. Open an array to inspect its scheduler elements.

If a source is stale, open its connection details to see the collection path and last observed jobs. When the service returns, individual logins may still need a successful collection. The health panel and the job inspector reflect these separately.

## Compare resources

From a pending job or a scheduler-related failure, choose **Find another place**. The comparison can carry the GPU request, a recognized model and an observed time limit. Check the fields when a value is unknown. The time limit is a ceiling, and a historical wait is only a reference. An SSH machine estimate uses the price of the whole machine and the requested hours.

**View original job** returns to the job with the previous experiment, filters and order. ComputeDeck can copy supported submission options. It never submits or cancels work.

## Storage and links

Saved views are local to this browser profile and service. Example views are separate from live views. The page link may contain the view name, search text or scheduler ID. Check these before sharing. Opening a link elsewhere does not transfer a saved view or grant access to a source.

Pin frequently used tools with the pin button in the tool's title bar. The Toolbox and command palette still reach enabled tools outside the sidebar.
