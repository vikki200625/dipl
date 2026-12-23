import "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name: string;
      email: string;
      role: string;
      permissions: string[];
      assignedProjects: string[];
    };
  }

  interface User {
    id: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    /** When this session signed in, in ms. Missing on sessions from before this was recorded. */
    signedInAt?: number;
    role: string;
    permissions: string[];
    assignedProjects: string[];
  }
}
