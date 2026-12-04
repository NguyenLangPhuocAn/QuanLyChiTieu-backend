import type { Server } from 'http';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { UsersModule } from './users.module';
import { UsersService } from './users.service';
import { PrismaService } from '../prisma/prisma.service';

describe('R2-09 login and password recovery quotas', () => {
  let app: INestApplication<Server>;
  const login = jest.fn(() =>
    Promise.resolve({ message: 'Đăng nhập thành công' }),
  );
  const forgotPassword = jest.fn(() =>
    Promise.resolve({
      message: 'Nếu email tồn tại, hệ thống đã gửi mã xác nhận.',
    }),
  );
  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({ imports: [UsersModule] })
      .overrideProvider(UsersService)
      .useValue({ login, forgotPassword })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterEach(async () => app.close());

  it.each([
    ['login', 10],
    ['forgot-password', 3],
  ] as const)(
    'R2-09 limits normalized email on %s without calling the account service again',
    async (route, allowed) => {
      for (let index = 0; index < allowed; index++)
        await request(app.getHttpServer())
          .post('/users/' + route)
          .send({
            email: index % 2 ? 'LINH@example.test' : 'linh@example.test',
            password: 'fixture-input-only',
          })
          .expect(201);
      const response = await request(app.getHttpServer())
        .post('/users/' + route)
        .send({ email: 'linh@example.test', password: 'fixture-input-only' });
      expect(response.status).toBe(429);
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(route === 'login' ? login : forgotPassword).toHaveBeenCalledTimes(
        allowed,
      );
    },
  );
  it('R2-09 also limits IP across different emails and ignores a forged forwarded header', async () => {
    for (let index = 0; index < 30; index++)
      await request(app.getHttpServer())
        .post('/users/login')
        .set('X-Forwarded-For', '192.0.2.' + (index + 1))
        .send({
          email: 'linh' + index + '@example.test',
          password: 'fixture-input-only',
        })
        .expect(201);
    await request(app.getHttpServer())
      .post('/users/login')
      .send({ email: 'khac@example.test', password: 'fixture-input-only' })
      .expect(429);
    expect(login).toHaveBeenCalledTimes(30);
  });
});
