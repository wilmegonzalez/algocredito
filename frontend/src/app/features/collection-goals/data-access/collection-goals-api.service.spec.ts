import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { CollectionGoalsApiService } from './collection-goals-api.service';

describe('CollectionGoalsApiService', () => {
  let api: CollectionGoalsApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        CollectionGoalsApiService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    api = TestBed.inject(CollectionGoalsApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('omite filtros vacíos y conserva false, página y límite', () => {
    api.collectionGoalDetails('goal-id', {
      responsibleUserId: '',
      search: '   ',
      status: '',
      channel: '',
      paymentType: '',
      from: '',
      to: '',
      unassignedOnly: false,
      page: 1,
      limit: 25
    }).subscribe();

    const request = http.expectOne((candidate) =>
      candidate.url.endsWith('/collection-goals/goal-id/details')
    );
    expect(request.request.params.keys().sort()).toEqual([
      'limit',
      'page',
      'unassignedOnly'
    ]);
    expect(request.request.params.get('unassignedOnly')).toBe('false');
    expect(request.request.params.get('page')).toBe('1');
    expect(request.request.params.get('limit')).toBe('25');
    request.flush({ goal: {}, items: [], summary: {}, pagination: {} });
  });
});
