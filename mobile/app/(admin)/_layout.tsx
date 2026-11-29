import { Tabs } from 'expo-router';
import { Users, GraduationCap, User, School } from 'lucide-react-native';

export default function AdminLayout() {
  return (
    <Tabs
      // The detail screens below live in this navigator too, so back has to return to the tab they
      // were opened from — the default ('firstRoute') would send every one of them to Students.
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: '#4F46E5',
        tabBarInactiveTintColor: '#9ca3af',
        tabBarStyle: { borderTopWidth: 1, borderTopColor: '#f3f4f6' },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
      }}
    >
      <Tabs.Screen
        name="students/index"
        options={{ title: 'Students', tabBarIcon: ({ color }) => <Users size={22} color={color} /> }}
      />
      <Tabs.Screen
        name="groups/index"
        options={{ title: 'Groups', tabBarIcon: ({ color }) => <School size={22} color={color} /> }}
      />
      <Tabs.Screen
        name="courses/index"
        options={{ title: 'Courses', tabBarIcon: ({ color }) => <GraduationCap size={22} color={color} /> }}
      />
      <Tabs.Screen
        name="profile"
        options={{ title: 'Profile', tabBarIcon: ({ color }) => <User size={22} color={color} /> }}
      />

      {/* Non-tab screens */}
      <Tabs.Screen name="students/[userId]" options={{ href: null }} />
      <Tabs.Screen name="groups/[groupId]" options={{ href: null }} />
      <Tabs.Screen name="courses/[courseId]/progress" options={{ href: null }} />
    </Tabs>
  );
}
