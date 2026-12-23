import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { connectDB } from "@/server/db/connection";
import { User } from "@/server/models/user";
import { Role } from "@/server/models/role";

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Credentials({
      name: "credentials",
      credentials: {
        identifier: { label: "Administrator ID or email", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const identifier = String(credentials?.identifier ?? "").trim().toLowerCase();
        if (!identifier || !credentials?.password) return null;

        await connectDB();

        const user = await User.findOne({
          ...(identifier.includes("@") ? { email: identifier } : { username: identifier }),
          isDeleted: false,
          isActive: true,
        }).select("+password");

        if (!user) return null;

        const isValid = await bcrypt.compare(
          credentials.password as string,
          user.password
        );
        if (!isValid) return null;

        await User.updateOne({ _id: user._id }, { lastLogin: new Date() });

        return { id: user._id.toString(), name: user.name, email: user.email };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.signedInAt = Date.now();
      }
      // Re-read role, permissions and project assignments from the DB on every request
      // (not just at sign-in) so an admin's changes apply immediately, without the
      // affected user having to sign out and back in.
      if (token.id) {
        await connectDB();
        const dbUser = await User.findById(token.id).lean();
        const passwordChanged = (dbUser?.passwordChangedAt?.getTime() ?? 0) > (token.signedInAt ?? 0);
        if (dbUser && dbUser.isActive && !dbUser.isDeleted && !passwordChanged) {
          // A deleted or missing role grants nothing.
          const role = await Role.findOne({ _id: dbUser.role, isDeleted: { $ne: true } }).lean();
          token.role = role?.code || "";
          token.permissions = role?.permissions ? [...role.permissions] : [];
          token.assignedProjects = (dbUser.assignedProjects || []).map((p: { toString(): string }) => p.toString());
        } else {
          // User was deactivated or deleted, or their password changed, after this session was issued — strip all
          // access immediately rather than letting a stale JWT stay privileged until it expires.
          token.role = "";
          token.permissions = [];
          token.assignedProjects = [];
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        (session.user as unknown as { role: string }).role = token.role as string;
        (session.user as unknown as { permissions: string[] }).permissions = token.permissions as string[];
        (session.user as unknown as { assignedProjects: string[] }).assignedProjects = token.assignedProjects as string[];
      }
      return session;
    },
  },
  pages: {
    signIn: "/login",
  },
  session: {
    strategy: "jwt",
  },
});
