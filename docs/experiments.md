# Following an experiment

An experiment is a saved view of job records. You can build one from existing work without adding a tracker or modifying a submission script.

## Choose the membership rule

Open **Jobs** and choose **Save view** in the **⋯** menu. Enter a name and choose a rule.

| Rule | Good for | When new jobs arrive |
| --- | --- | --- |
| Cluster and search | Revisiting a query such as `llm-sft` on Cluster A | Matching jobs join the view. Choosing all clusters is an explicit cross-cluster search. |
| Job name prefix | Following a recurring sweep under a single login | Only names starting with the prefix under that login match. Matching is case-sensitive. |
| Select individual jobs | Combining particular runs from more than one connection | The selection stays fixed. Edit the view to add or remove members. |

Review the matching rows before saving. The preview includes last-known jobs and recent failures, so you can see whether a short prefix is too broad. A selected job that leaves the available records stays in the editor as **No longer seen**. Its outcome is unknown. If a selected login is removed or disabled, the remaining jobs stay visible and the counts indicate incomplete coverage.

Saved views are listed under **Views** in the **⋯** menu. The saved tab and sort apply when you open the view by name. You can still change tabs or narrow a saved view using the search field. **All jobs** leaves the saved view. **Edit view** lets you change its name or membership, remove it, or unpin it. Removing a view leaves the underlying jobs alone.

## Use the overview

**Pin to Overview** adds the view to **Saved views** on Overview, with how many of its jobs are running, queued and failed; a count of zero is left out. Open a count to see its jobs. Jobs that left the records are counted as **No longer seen**. Open an array to inspect its tasks.

If a login has no current data, open it under **Connections** to see what stops it and the jobs it last reported. When the service returns, individual logins may still need a successful refresh; each job says how old its data is.

## Compare resources

From a queued job (unless it waits for something it asked for itself), or a failure blamed on memory, the time limit, a node or preemption, choose **Where to run it**. The comparison carries the GPU request, a model when there is exactly one, the time limit and the memory the job asked for, more for one that ran out of it; its command is the one the job's panel gives, for the same tasks of an array. Check the fields when a value is unknown. The time limit is a ceiling, and a typical wait is only a reference. An SSH machine estimate uses the price of the whole machine and the requested hours.

Under **Like a recent job**, choosing another job replaces the time limit taken from the first. A run time you typed yourself stays; the 8 hours the page starts with are not yours and go. If the job has no known limit, enter the hours you need.

**View job** returns to the job with the previous experiment, filters and order. Comparing a failure still points to the failure record if the same job ID is requeued. ComputeDeck can copy supported submission options. It never submits or cancels work.

## Read-only viewing

When the menu says **Read-only** at its foot (on a phone, the line under the header), Refresh retrieves the latest snapshot already held by the service. It leaves the collection schedule alone. You can still open a job, compare places and save views locally. The viewer omits or disables service controls and rejects writes through the client API.

A host can select this presentation with `?readonly=1` before the page fragment. Enforce access separately at the service or its gateway. A URL option alone cannot secure an endpoint.

## Storage and links

Saved views are local to this browser profile and service. Example views are separate from live views. The page link may contain the view name, search text or scheduler ID. Check these before sharing. Opening a link elsewhere does not transfer a saved view or grant access to a source.
