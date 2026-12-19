import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { withTenant } from "../shared/db/tenant.js";

type StaffQuestion = {
  id: string;
  type: string;
  acceptedAnswers: string[];
  options: { id: string; isCorrect: boolean }[];
};

describe("quizzes", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const run = randomUUID().slice(0, 8);
  const emails = { a: `a-${run}@example.com`, l: `l-${run}@example.com` };
  const token = { a: "", l: "" };
  let orgA = "";
  let base = "";
  let sectionId = "";
  let quizLessonId = "";
  let attemptId = "";

  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    bearer: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { authorization: `Bearer ${bearer}` },
      payload,
    });

  const register = async (email: string) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email, password: "correct-horse-battery", name: "Test" },
    });
    return res.json().accessToken as string;
  };

  // Builds a fully correct answer sheet from the staff view of a quiz
  const correctAnswers = async (lessonId: string) => {
    const quiz = (
      await call("GET", `${base}/lessons/${lessonId}/quiz`, token.a)
    ).json();
    return (quiz.questions as StaffQuestion[]).map((q) =>
      q.type === "SHORT_ANSWER"
        ? { questionId: q.id, text: q.acceptedAnswers[0] }
        : {
            questionId: q.id,
            optionIds: q.options.filter((o) => o.isCorrect).map((o) => o.id),
          },
    );
  };

  const attemptsUrl = (lessonId: string) =>
    `${base}/lessons/${lessonId}/quiz/attempts`;

  const questions = {
    single: {
      type: "SINGLE_CHOICE",
      prompt: "Capital of France?",
      options: [
        { text: "Paris", isCorrect: true },
        { text: "Rome", isCorrect: false },
      ],
    },
    multiple: {
      type: "MULTIPLE_CHOICE",
      prompt: "Pick the primes",
      options: [
        { text: "2", isCorrect: true },
        { text: "3", isCorrect: true },
        { text: "4", isCorrect: false },
      ],
    },
    short: {
      type: "SHORT_ANSWER",
      prompt: "Opposite of up?",
      acceptedAnswers: ["down"],
    },
  };

  beforeAll(async () => {
    app = await buildApp();
    token.a = await register(emails.a);
    token.l = await register(emails.l);

    orgA = (
      await call("POST", "/orgs", token.a, {
        name: "Org A",
        slug: `org-a-${run}`,
      })
    ).json().id;
    await call("POST", `/orgs/${orgA}/members`, token.a, {
      email: emails.l,
      role: "LEARNER",
    });

    const courseId = (
      await call("POST", `/orgs/${orgA}/courses`, token.a, {
        title: "Quiz Course",
        slug: `quiz-${run}`,
      })
    ).json().id;
    base = `/orgs/${orgA}/courses/${courseId}`;
    sectionId = (
      await call("POST", `${base}/sections`, token.a, { title: "S1" })
    ).json().id;
    await call("PATCH", `${base}/status`, token.a, { status: "PUBLISHED" });
  });

  afterAll(async () => {
    await app.prisma.organization.deleteMany({ where: { id: orgA } });
    await app.prisma.user.deleteMany({
      where: { email: { in: Object.values(emails) } },
    });
    await app.close();
  });

  it("builds a quiz and validates questions", async () => {
    const created = await call(
      "POST",
      `${base}/sections/${sectionId}/quizzes`,
      token.a,
      {
        title: "Quiz 1",
        passingPercent: 50,
        maxAttempts: 2,
      },
    );
    expect(created.statusCode).toBe(201);
    quizLessonId = created.json().lessonId;

    const twoCorrect = {
      ...questions.single,
      options: [
        { text: "A", isCorrect: true },
        { text: "B", isCorrect: true },
      ],
    };
    const bad1 = await call(
      "POST",
      `${base}/lessons/${quizLessonId}/quiz/questions`,
      token.a,
      twoCorrect,
    );
    expect(bad1.statusCode).toBe(400);
    const bad2 = await call(
      "POST",
      `${base}/lessons/${quizLessonId}/quiz/questions`,
      token.a,
      {
        type: "SHORT_ANSWER",
        prompt: "No answers",
        acceptedAnswers: [],
      },
    );
    expect(bad2.statusCode).toBe(400);

    for (const q of Object.values(questions)) {
      const res = await call(
        "POST",
        `${base}/lessons/${quizLessonId}/quiz/questions`,
        token.a,
        q,
      );
      expect(res.statusCode).toBe(201);
    }
    const staff = await call(
      "GET",
      `${base}/lessons/${quizLessonId}/quiz`,
      token.a,
    );
    expect(staff.json().questions).toHaveLength(3);

    // The quiz shows up in the course outline as a QUIZ lesson
    const outline = (await call("GET", `${base}/outline`, token.a)).json();
    expect(outline.sections[0].lessons[0].type).toBe("QUIZ");
  });

  it("needs enrollment and never leaks answers to learners", async () => {
    expect(
      (await call("GET", `${base}/lessons/${quizLessonId}/quiz`, token.l))
        .statusCode,
    ).toBe(403);

    const early = await call("POST", attemptsUrl(quizLessonId), token.l);
    expect(early.statusCode).toBe(403);
    expect(early.json().error.code).toBe("NOT_ENROLLED");

    await call("POST", `${base}/enroll`, token.l);
    const start = await call("POST", attemptsUrl(quizLessonId), token.l);
    expect(start.statusCode).toBe(201);
    expect(start.json().questions).toHaveLength(3);
    expect(start.body).not.toContain("isCorrect");
    expect(start.body).not.toContain("acceptedAnswers");
    attemptId = start.json().attemptId;

    // Starting again resumes the same attempt
    const resume = await call("POST", attemptsUrl(quizLessonId), token.l);
    expect(resume.statusCode).toBe(200);
    expect(resume.json().attemptId).toBe(attemptId);
  });

  it("grades a failing attempt without completing the lesson", async () => {
    const [first] = await correctAnswers(quizLessonId); // only question 1 right
    const res = await call(
      "POST",
      `${attemptsUrl(quizLessonId)}/${attemptId}/submit`,
      token.l,
      {
        answers: first ? [first] : [],
      },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().passed).toBe(false);
    expect(res.json().scorePercent).toBe(33);

    const me = await call("GET", `${base}/enrollments/me`, token.l);
    expect(me.json().completedLessonIds).toHaveLength(0);

    const again = await call(
      "POST",
      `${attemptsUrl(quizLessonId)}/${attemptId}/submit`,
      token.l,
      {
        answers: [],
      },
    );
    expect(again.statusCode).toBe(409);
  });

  it("completes the lesson when the quiz is passed", async () => {
    const start = await call("POST", attemptsUrl(quizLessonId), token.l);
    expect(start.json().attemptNumber).toBe(2);

    const res = await call(
      "POST",
      `${attemptsUrl(quizLessonId)}/${start.json().attemptId}/submit`,
      token.l,
      { answers: await correctAnswers(quizLessonId) },
    );
    expect(res.json().passed).toBe(true);
    expect(res.json().scorePercent).toBe(100);

    const me = await call("GET", `${base}/enrollments/me`, token.l);
    expect(me.json().completedLessonIds).toContain(quizLessonId);
    expect(me.json().status).toBe("COMPLETED");
  });

  it("enforces the attempt limit", async () => {
    const res = await call("POST", attemptsUrl(quizLessonId), token.l);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("ATTEMPTS_EXHAUSTED");

    const list = await call("GET", attemptsUrl(quizLessonId), token.l);
    expect(list.json()).toHaveLength(2);
  });

  it("blocks completing a quiz lesson by hand", async () => {
    const res = await call(
      "PUT",
      `${base}/lessons/${quizLessonId}/progress`,
      token.l,
      {
        completed: true,
      },
    );
    expect(res.statusCode).toBe(400);
  });

  it("closes late submissions as timed out", async () => {
    const created = await call(
      "POST",
      `${base}/sections/${sectionId}/quizzes`,
      token.a,
      {
        title: "Timed quiz",
        passingPercent: 50,
        timeLimitMinutes: 5,
      },
    );
    const lessonId = created.json().lessonId;
    await call(
      "POST",
      `${base}/lessons/${lessonId}/quiz/questions`,
      token.a,
      questions.single,
    );

    const start = await call("POST", attemptsUrl(lessonId), token.l);
    expect(start.json().expiresAt).not.toBeNull();
    const id = start.json().attemptId;

    // Pretend the attempt started long ago
    await withTenant(app.prisma, orgA, (db) =>
      db.quizAttempt.update({
        where: { id },
        data: { expiresAt: new Date(Date.now() - 10 * 60_000) },
      }),
    );

    const res = await call(
      "POST",
      `${attemptsUrl(lessonId)}/${id}/submit`,
      token.l,
      {
        answers: await correctAnswers(lessonId),
      },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().timedOut).toBe(true);
    expect(res.json().passed).toBe(false);
    expect(res.json().scorePercent).toBe(0);
  });
});
