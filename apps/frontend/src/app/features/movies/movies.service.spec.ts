import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import type { Movie } from '@life-os/shared-types';
import { Subject } from 'rxjs';
import { expect, it } from 'vitest';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ToastService } from '../../core/toast.service';
import { MoviesService } from './movies.service';

const settle = () => new Promise((done) => setTimeout(done));

function setup() {
  const sent: { call: string; answer: Subject<unknown> }[] = [];
  const request = (method: string) => (path: string) => {
    const answer = new Subject<unknown>();
    return Object.assign(answer, {
      subscribe: (...args: never[]) => {
        sent.push({ call: `${method} ${path}`, answer });
        return Subject.prototype.subscribe.apply(answer, args);
      },
    });
  };
  const api = { get: request('GET'), post: request('POST'), patch: request('PATCH'), delete: request('DELETE') };
  const injector = Injector.create({ providers: [
      { provide: ApiService, useValue: api },
      { provide: AuthService, useValue: { token: () => 'jwt' } },
      { provide: ToastService, useValue: { error() {} } },
    ] });
  const answer = async (i: number, value: unknown) => {
    sent[i].answer.next(value);
    sent[i].answer.complete();
    await settle();
  };
  return { svc: runInInjectionContext(injector, () => new MoviesService()), calls: () => sent.map((s) => s.call), sent, answer };
}
const film = (id: string, more: Partial<Movie> = {}) => ({ id, title: id, status: 'to_watch', videos: [], ...more }) as unknown as Movie;

it('sends changes one at a time, the later one wins', async () => {
  const { svc, calls, answer } = setup();
  svc.movies.set([film('a')]);
  svc.update('a', { status: 'watching' });
  svc.update('a', { status: 'watched' });
  await settle();
  expect(calls()).toEqual(['PATCH /api/movies/a']);
  await answer(0, film('a', { status: 'watching' }));
  expect(calls()).toHaveLength(2);
  await answer(1, film('a', { status: 'watched' }));
  expect(svc.movies()[0].status).toBe('watched');
});

it('goes on after a failed change', async () => {
  const { svc, calls, sent } = setup();
  svc.update('a', { status: 'watching' });
  svc.remove('a');
  await settle();
  sent[0].answer.error(new Error('offline'));
  await settle();
  expect(calls()[1]).toBe('DELETE /api/movies/a');
});

it('reads the list again when something changed while it was loading', async () => {
  const { svc, calls, answer } = setup();
  svc.movies.set([film('a'), film('b')]);
  svc.load();
  svc.remove('a');
  await settle();
  await answer(1, null);
  await answer(0, [film('a'), film('b')]); // read before the removal
  expect(svc.movies().map((m) => m.id)).toEqual(['b']);
  expect(calls()[2]).toBe('GET /api/movies');
  await answer(2, [film('b')]);
  expect(svc.loading()).toBe(false);
});
