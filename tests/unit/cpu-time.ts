/**
 * The processor time a piece of work takes, in milliseconds, for the tests that guard against input made to be slow
 * (a pattern that backtracks, a scan that starts again at every character). The time on the clock says as much about
 * the runner as about the work: on a shared CI runner with more test workers than cores, a process waits its turn for
 * a core, and that wait was read as the work being slow. The processor time this process spends is the work's own,
 * however many other processes want the same cores.
 *
 * The work runs once first, unmeasured, so what is measured is the work and not the first call's compiling of it:
 * input made to be slow is slow on every call, and compiling varies with the runner more than the work does.
 */
export async function cpuTime(work: () => unknown): Promise<number> {
  await work();
  const before = process.cpuUsage();
  await work();
  const spent = process.cpuUsage(before);
  return (spent.user + spent.system) / 1000;
}
